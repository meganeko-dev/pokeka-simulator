// 判断環境の親スレッドと子スレッドの受け渡し（WP-1B B1）。
// エンジンは判断をその場で（同期的に）決めるので、判断のところで止めるために、エンジンを子スレッドで動かし、
// 判断の点で SharedArrayBuffer と Atomics.wait で待たせる。親は Atomics.wait で子の知らせを待つ。
//   ctrl[0]: 0 = 子が動いている、1 = 子が知らせを置いた（子は返事待ち）、2 = 親が返事を置いた
//   ctrl[1]: 置いた JSON のバイト数
export const BRIDGE_BYTES = 32 * 1024 * 1024;

export function createBridgeBuffers() {
  return { ctrlSab: new SharedArrayBuffer(16), dataSab: new SharedArrayBuffer(BRIDGE_BYTES) };
}

const enc = new TextEncoder(), dec = new TextDecoder();

function write(data, ctrl, obj) {
  const bytes = enc.encode(JSON.stringify(obj));
  if (bytes.length > data.length) throw new Error(`受け渡しの大きさが上限を超えた: ${bytes.length}`);
  data.set(bytes, 0);
  Atomics.store(ctrl, 1, bytes.length);
}
function read(data, ctrl) {
  const n = Atomics.load(ctrl, 1);
  return JSON.parse(dec.decode(data.slice(0, n)));
}

/** 子スレッドの側: 知らせを置いて、親の返事を待つ */
export function childChannel({ ctrlSab, dataSab }) {
  const ctrl = new Int32Array(ctrlSab), data = new Uint8Array(dataSab);
  return {
    request(obj) {
      write(data, ctrl, obj);
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0);
      while (Atomics.load(ctrl, 0) !== 2) Atomics.wait(ctrl, 0, 1);
      const reply = read(data, ctrl);
      Atomics.store(ctrl, 0, 0);
      return reply;
    },
  };
}

/** 親スレッドの側: 子の知らせを待つ／返事を置く */
export function parentChannel({ ctrlSab, dataSab }, { timeoutMs = 120000 } = {}) {
  const ctrl = new Int32Array(ctrlSab), data = new Uint8Array(dataSab);
  return {
    receive() {
      const t0 = Date.now();
      while (Atomics.load(ctrl, 0) !== 1) {
        const r = Atomics.wait(ctrl, 0, Atomics.load(ctrl, 0), 1000);
        if (r === "timed-out" && Date.now() - t0 > timeoutMs) throw new Error("判断環境: 子スレッドの知らせが時間内に来なかった");
      }
      return read(data, ctrl);
    },
    reply(obj) {
      write(data, ctrl, obj);
      Atomics.store(ctrl, 0, 2);
      Atomics.notify(ctrl, 0);
    },
  };
}
