// How the splits of a tab are arranged: rows and columns inside each other, like
// Chatterino's. A place is { id, size } for one split, or { dir, kids, size }
// where dir is 'row' (side by side) or 'col' (one above the other).

const isBox = (n) => Boolean(n && Array.isArray(n.kids));
const size = (n) => (Number.isFinite(n?.size) && n.size > 0 ? n.size : 1);

// The saved arrangement, without splits that are gone and with ones it lacks.
export function tidy(tree, ids) {
  const seen = new Set();
  const walk = (n) => {
    if (!isBox(n)) return n && ids.includes(n.id) && !seen.has(n.id) && seen.add(n.id) ? { id: n.id, size: size(n) } : null;
    const dir = n.dir === 'col' ? 'col' : 'row';
    const kids = n.kids.map(walk).filter(Boolean).flatMap((k) => {
      if (!isBox(k) || k.dir !== dir) return [k];
      // A row in a row is one row. Its parts keep their share.
      const all = k.kids.reduce((t, x) => t + size(x), 0);
      return k.kids.map((x) => ({ ...x, size: (size(x) / all) * size(k) }));
    });
    return !kids.length ? null : kids.length === 1 ? { ...kids[0], size: size(n) } : { dir, kids, size: size(n) };
  };
  let root = walk(tree);
  if (!isBox(root)) root = { dir: 'row', kids: root ? [root] : [], size: 1 };
  const missing = ids.filter((id) => !seen.has(id));
  if (!missing.length) return root;
  if (root.dir === 'col' && root.kids.length) root = { dir: 'row', kids: [root], size: 1 };
  const usual = root.kids.length ? root.kids.reduce((t, k) => t + size(k), 0) / root.kids.length : 1;
  root.kids.push(...missing.map((id) => ({ id, size: usual })));
  return root;
}

// Puts a split beside another. side: left, right, top or bottom.
export function place(tree, ids, id, target, side) {
  if (id === target) return tidy(tree, ids);
  const root = tidy(tree, ids.filter((x) => x !== id));
  const dir = side === 'top' || side === 'bottom' ? 'col' : 'row';
  const first = side === 'left' || side === 'top';
  const put = (box) => {
    const at = box.kids.findIndex((k) => k.id === target);
    if (at < 0) return box.kids.some((k) => isBox(k) && put(k));
    const old = box.kids[at];
    if (box.dir === dir) {
      const half = size(old) / 2;
      old.size = half;
      box.kids.splice(first ? at : at + 1, 0, { id, size: half });
    } else {
      const pair = [{ id, size: 1 }, { id: target, size: 1 }];
      box.kids[at] = { dir, size: size(old), kids: first ? pair : pair.reverse() };
    }
    return true;
  };
  put(root);
  return tidy(root, ids);
}

export const order = (n) => (isBox(n) ? n.kids.flatMap(order) : [n.id]);

// Which side of a box a point is nearest to.
export function sideOf(box, x, y) {
  const [l, t] = [(x - box.left) / box.width, (y - box.top) / box.height];
  return [['left', l], ['right', 1 - l], ['top', t], ['bottom', 1 - t]].sort((a, b) => a[1] - b[1])[0][0];
}

// The nearest box in a direction, for Alt and the arrow keys.
export function neighbour(from, boxes, way) {
  const mid = (b) => [b.left + b.width / 2, b.top + b.height / 2];
  const [x, y] = mid(from);
  const best = boxes.map((b, i) => {
    const [dx, dy] = [mid(b)[0] - x, mid(b)[1] - y];
    const ahead = { left: -dx, right: dx, above: -dy, below: dy }[way];
    const aside = Math.abs(way === 'left' || way === 'right' ? dy : dx);
    return [i, ahead, ahead + aside * 2];
  }).filter((b) => b[1] > 5).sort((a, b) => a[2] - b[2])[0];
  return best ? best[0] : -1;
}
