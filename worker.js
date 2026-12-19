// ブラウザの裏側(Web Worker)で Python(Pyodide)を動かし、スタジオの描画を行う。
// 画面側から鍵を受け取り、暗号化された本体と写真をその場で復号して使う。
// モジュール形式の Worker として読み込む(Pyodide 314 の pyodide.js は importScripts では読めない)
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let py, key, manifest, renderFn;
const say = (m) => postMessage({ type: "progress", text: m });

async function fetchBytes(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(url + " を読み込めません(" + r.status + ")");
  return new Uint8Array(await r.arrayBuffer());
}
async function unseal(url) {   // 先頭 12 バイトが nonce、残りが暗号文(パスワードなしならそのまま)
  const b = await fetchBytes(url);
  if (!key) return b;
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12) }, key, b.slice(12)));
}

async function init() {
  say("Python を準備中(1/3)…初回は約 30 MB をダウンロードします");
  const [core] = await Promise.all([unseal("core.bin"), (async () => { py = await loadPyodide({ indexURL: PYODIDE }); })()]);
  say("計算ライブラリを読み込み中(2/3)…");
  await py.loadPackage(["numpy", "scipy", "pillow"]);
  say("ガラスのデータを準備中(3/3)…");
  py.unpackArchive(core.buffer, "zip", { extractDir: "/app" });
  manifest = JSON.parse(py.FS.readFile("/app/manifest.json", { encoding: "utf8" }));
  await py.runPythonAsync(`
import sys, os, json, warnings
warnings.filterwarnings("ignore")
os.chdir("/app"); sys.path[:0] = ["/app", "/app/scripts"]
import studio

def ui():
    return json.dumps(dict(C=studio.CONTROLS, CH=studio.CHOICES, PRE=studio.PRESETS, BASE=studio.DEFAULT,
                           GUI=studio.GLASS_UI), ensure_ascii=False)

def render(qs, res, ss):
    q = {**{k: str(v) for k, v in studio.BASE.items()}, **{k: str(v) for k, v in json.loads(qs).items()}}
    png, dt = studio.render_png(q, int(min(max(res, 64), 1200)), int(min(max(ss, 1), 3)))
    with open("/tmp/out.png", "wb") as f:
        f.write(png)
    return dt
`);
  renderFn = py.globals.get("render");
  postMessage({ type: "ready", ui: JSON.parse(py.globals.get("ui")()) });
}

async function render(m) {
  const it = m.q.interior || "";
  if (it.startsWith("photo:")) {                     // 背景の写真は選ばれたときに初めて読み込む
    const p = it.slice(6), dst = "/app/" + p;
    if (!manifest[p]) throw new Error("この写真は入っていません: " + p);
    if (!py.FS.analyzePath(dst).exists) {
      say("背景の写真を読み込み中…");
      const b = await unseal("a/" + manifest[p] + ".bin");
      py.FS.mkdirTree(dst.slice(0, dst.lastIndexOf("/")));
      py.FS.writeFile(dst, b);
    }
  }
  say(m.hq ? "高画質で描画中…" : "下書きを描画中…");
  const dt = renderFn(JSON.stringify(m.q), m.res, m.ss);
  const png = py.FS.readFile("/tmp/out.png");
  postMessage({ type: "done", id: m.id, png: png.buffer, dt }, [png.buffer]);
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") { key = m.key; await init(); }
    else if (m.type === "render") await render(m);
  } catch (err) {
    postMessage({ type: "error", id: m.id, text: String(err && err.message || err).split("\n").slice(-3).join("\n") });
  }
};
