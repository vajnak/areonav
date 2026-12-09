/**
 * Binary min-heap on typed arrays (key: float, value: int32).
 * Duplicate pushes are allowed; callers skip stale entries on pop.
 */
export class MinHeap {
  constructor(capacity = 1 << 16) {
    this.keys = new Float64Array(capacity);
    this.vals = new Int32Array(capacity);
    this.size = 0;
    this.topKey = 0;
  }

  push(key, val) {
    if (this.size === this.keys.length) this.#grow();
    const k = this.keys, v = this.vals;
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }

  /** Removes and returns the smallest value; its key is left in `topKey`. */
  pop() {
    const k = this.keys, v = this.vals;
    const top = v[0];
    this.topKey = k[0];
    const n = --this.size;
    if (n > 0) {
      const key = k[n], val = v[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }

  #grow() {
    const nk = new Float64Array(this.keys.length * 2);
    const nv = new Int32Array(this.vals.length * 2);
    nk.set(this.keys);
    nv.set(this.vals);
    this.keys = nk;
    this.vals = nv;
  }
}
