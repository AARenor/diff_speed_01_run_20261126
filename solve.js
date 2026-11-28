// A faster drop-in for makefun-diff 1.0.0.  The line splitting, prefix/suffix
// peel, deletion-wins tie-break, unbounded diagonals, hunk context and bare-EOF
// marker all follow the reference exactly; the search uses one flat trace
// buffer of integers instead of an object per path and per component.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const OP_CHAR = ['=', '-', '+'];
const EMPTY = 0; // a diagonal slot with no path; a stored x is shifted by 2

function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + (parts[last] === '' ? 0 : 1));
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  return lines;
}
function hashLine(s) {
  const len = s.length;
  return ((len * 2246822519) ^ (s.charCodeAt(0) * 3266489917) ^ (s.charCodeAt(1) * 668265263) ^ s.charCodeAt(len - 2)) | 0;
}


function written(op, line) {
  return line.endsWith('\n') ? `${OP_CHAR[op]}${line}` : `${OP_CHAR[op]}${line}\n%\n`;
}
// One scratch buffer is reused across cases; no case's answer or state is
// carried into the next one, and every slot that can be read is written.
let sharedTrace = null;

function middleRuns(a, b, ha, hb, ao, bo, alen, blen) {
  // trace[offset[d] + j] is the furthest old-line index reached at edit
  // distance d on diagonal k = 2*j - d, plus two (zero means unreached).
  if (sharedTrace === null) sharedTrace = new Int32Array(1 << 26);
  let trace = sharedTrace;
  const offsets = [0];

  // Depth 0: the initial snake, exactly extractCommon's forward walk.
  let x = -1;
  let y = -1;
  while (x + 1 < alen && y + 1 < blen && ha[ao + x + 1] === hb[bo + y + 1] && a[ao + x + 1] === b[bo + y + 1]) {

    x++;
    y++;
  }
  trace[0] = x + 2;
  if (x + 1 >= alen && y + 1 >= blen) {
    return [{ kind: KEEP, count: x + 1 }];
  }

  let finalD = -1;
  let finalJ = 0;
  for (let d = 1; d <= alen + blen; d++) {
    const need = ((d + 1) * (d + 2)) / 2;
    if (need > trace.length) {
      let cap = trace.length * 2;
      while (cap < need) cap *= 2;
      const grown = new Int32Array(cap);
      grown.set(trace);
      trace = grown;
      sharedTrace = trace;
    }
    const off = (d * (d + 1)) / 2;
    offsets[d] = off;
    const poff = offsets[d - 1];
    let done = false;
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      const del = j > 0 ? trace[poff + j - 1] : EMPTY;
      const ins = j < d ? trace[poff + j] : EMPTY;
      // The endpoint the two candidate moves would start their snake from.
      const byDeletion = del - 1; // x of the previous path + 1
      const byInsertion = ins - 2; // x of the previous path
      const canDel = del !== EMPTY && byDeletion < alen;
      const canIns = ins !== EMPTY && byInsertion - k < blen;
      if (!canDel && !canIns) {
        trace[off + j] = EMPTY;
        continue;
      }
      // make.fun's tie-break: the path further into the old text wins; on a
      // tie the deletion wins.  No diagonals are pruned at either edge.
      let nx = byDeletion >= byInsertion ? byDeletion : byInsertion;
      let ny = nx - k;
      while (nx + 1 < alen && ny + 1 < blen && ha[ao + nx + 1] === hb[bo + ny + 1] && a[ao + nx + 1] === b[bo + ny + 1]) {
        nx++;
        ny++;
      }
      trace[off + j] = nx + 2;
      if (nx + 1 >= alen && ny + 1 >= blen) {
        finalD = d;
        finalJ = j;
        done = true;
        break;
      }
    }
    if (done) break;
  }

  // Walk the winning path back.  Each step holds the edit made at that depth
  // and the length of the snake that followed it.
  const steps = [];
  let d = finalD;
  let j = finalJ;
  let bx = trace[offsets[finalD] + finalJ] - 2;
  while (d > 0) {
    const poff = offsets[d - 1];
    const k = 2 * j - d;
    const del = j > 0 ? trace[poff + j - 1] : EMPTY;
    const ins = j < d ? trace[poff + j] : EMPTY;
    const byDeletion = del - 1;
    const byInsertion = ins - 2;
    const canDel = del !== EMPTY && byDeletion < alen;
    const canIns = ins !== EMPTY && byInsertion - k < blen;
    let base;
    let op;
    if (canDel && (!canIns || byDeletion >= byInsertion)) {
      base = byDeletion;
      op = DELETE;
      j--;
    } else {
      base = byInsertion;
      op = INSERT;
    }
    steps.push(op, bx - base);
    d--;
    bx = trace[offsets[d] + j] - 2;
  }

  const runs = [];
  const initialKeep = trace[0] - 1;
  if (initialKeep > 0) runs.push({ kind: KEEP, count: initialKeep });
  for (let i = steps.length - 2; i >= 0; i -= 2) {
    const op = steps[i];
    const count = steps[i + 1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === op) last.count++;
    else runs.push({ kind: op, count: 1 });
    if (count > 0) runs.push({ kind: KEEP, count });
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  const ha = new Int32Array(n);
  const hb = new Int32Array(m);
  for (let i = 0; i < n; i++) ha[i] = hashLine(a[i]);
  for (let i = 0; i < m; i++) hb[i] = hashLine(b[i]);

  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const alen = n - prefix - suffix;
  const blen = m - prefix - suffix;
  if (alen > 0 || blen > 0) {
    const middle = middleRuns(a, b, ha, hb, prefix, prefix, alen, blen);
    for (let i = 0; i < middle.length; i++) runs.push(middle[i]);
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined && h.length > 0 ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [
    `${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`,
  ];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      while (at < c.o) out.push(written(KEEP, a[at++]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    while (at < oldEnd) out.push(written(KEEP, a[at++]));
  }
  return out.join('');
}
