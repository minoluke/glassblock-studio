// ブラウザの裏側(Web Worker)で Python(Pyodide)を動かし、スタジオの描画を行う。
// 画面側から鍵を受け取り、暗号化された本体と写真をその場で復号して使う。
// モジュール形式の Worker として読み込む(Pyodide 314 の pyodide.js は importScripts では読めない)
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

let py, key, manifest, renderFn, sceneFn, uploadFn;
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
ui = lambda: json.dumps(studio.ui_config(), ensure_ascii=False)

def render(qs, res, ss):   # 手元のサーバーと同じ入口(studio.render_query)で描く
    png, dt = studio.render_query(json.loads(qs), res, ss)
    with open("/tmp/out.png", "wb") as f:
        f.write(png)
    return dt

def upload():              # 見る人が読み込んだ写真(手元のサーバーの /upload と同じ studio.save_upload)
    with open("/tmp/upload_in.jpg", "rb") as f:
        return studio.save_upload(f.read())

def scene(qs, parts):      # 3D 配置に貼る画像(手元のサーバーの /scene と同じ studio.scene_textures)
    return json.dumps(studio.scene_textures(json.loads(qs), parts.split(",")))
`);
  renderFn = py.globals.get("render"); sceneFn = py.globals.get("scene"); uploadFn = py.globals.get("upload");
  postMessage({ type: "ready", ui: JSON.parse(py.globals.get("ui")()) });
}

async function ensurePhoto(q) {                       // 背景の写真は選ばれたときに初めて読み込む
  const it = q.interior || "";
  if (it.startsWith("photo:")) {
    const p = it.slice(6), dst = "/app/" + p;
    if (!manifest[p]) throw new Error("この写真は入っていません: " + p);
    if (!py.FS.analyzePath(dst).exists) {
      say("背景の写真を読み込み中…");
      const b = await unseal("a/" + manifest[p] + ".bin");
      py.FS.mkdirTree(dst.slice(0, dst.lastIndexOf("/")));
      py.FS.writeFile(dst, b);
    }
  }
}

async function render(m) {
  await ensurePhoto(m.q);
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
    else if (m.type === "upload") { py.FS.writeFile("/tmp/upload_in.jpg", new Uint8Array(m.data)); postMessage({ type: "uploaded", id: m.id, pid: uploadFn() }); }
    else if (m.type === "scene") { await ensurePhoto(m.q); postMessage({ type: "scene", id: m.id, data: JSON.parse(sceneFn(JSON.stringify(m.q), m.parts)) }); }
  } catch (err) {
    if (m.type === "scene") return postMessage({ type: "scene", id: m.id, data: null });
    if (m.type === "upload") return postMessage({ type: "uploaded", id: m.id, pid: null, text: String(err && err.message || err).split("\n").slice(-1)[0] });   // 3D の画像が作れなくても描画は止めない
    postMessage({ type: "error", id: m.id, text: String(err && err.message || err).split("\n").slice(-3).join("\n") });
  }
};
