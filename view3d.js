// 3D 配置:カメラ・ブロックの壁・店内の背景・街側(空と向かいの建物/街灯)の位置関係を描く(three.js)。
// 手元版と公開版で共通。寸法は studio.geometry()(ui.json の GEO)から受け取り、
// カメラの置き方・写る範囲・街灯の向きは gbsim/photo.py の _camera / render_photo と同じ式で求める。
//
// 座標:Python の世界は mm、x = 右・y = 上・z = 店内向き(街側から壁を見て x が右になる左手系)。
// three.js では m にして z の向きを逆にする(そのままだと鏡写しに見えるため)。街側が +z、店内が −z。
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const DEG = Math.PI / 180;
const V = (p) => new THREE.Vector3(p[0] / 1000, p[1] / 1000, -p[2] / 1000);   // Python の点(mm)→ three.js(m)
const sub = (a, b) => a.map((v, i) => v - b[i]), add = (a, b) => a.map((v, i) => v + b[i]), mul = (a, k) => a.map(v => v * k);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / Math.hypot(...a));
const COL = { cam: 0xff7a1a, lamp: 0xffcc33, wall: 0x7cc6d6, edge: 0xa8e2ee };
const INT_COL = { night: "#7a5c44", store_day: "#55302a", day: "#3a3632" };   // 作った絵の店内のおおよその色(目安。カメラの線と見分けやすいよう落ち着いた色)
const R_DOME = 150;                                                             // 街側の景色を貼る球の半径 [m](景色は無限遠)

// ---- 画面の値 → 配置(mm)。gbsim/photo.py と同じ式 ----
export function layout(st, geo, photoAspect) {
  const P = geo.W + geo.J;
  const T = [geo.target[0] * P + geo.W / 2, geo.target[1] * P + geo.W / 2, 0];        // 狙うブロックの中心
  const yaw = +st.yaw * DEG, pitch = +st.pitch * DEG, dist = +st.dist * 1000, frame = +st.frame * 1000;
  const C = [T[0] + dist * Math.sin(yaw) * Math.cos(pitch), T[1] - dist * Math.sin(pitch), T[2] - dist * Math.cos(yaw) * Math.cos(pitch)];
  const f = norm(sub(T, C)), r = norm(cross([0, 1, 0], f)), u = cross(f, r);
  const it = String(st.interior);
  let aspect = 1;                                                                 // 画像の横/縦(studio.aspect_of と同じ決め方)
  if (st.aspect === "auto") aspect = it.startsWith("photo:") && photoAspect ? photoAspect : 1;
  else { const [w, h] = (st.aspect + ":1").split(":"); aspect = +w / +h; }
  const hw = frame / 2 / dist, hh = hw / aspect;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {        // 画像の四隅の光線が壁の前面に当たる点
    const d = norm(add(f, add(mul(r, sx * hw), mul(u, sy * hh))));
    const t = (-0.5 - C[2]) / d[2], hit = d[2] > 1e-6 && isFinite(t) && t < dist * 50;
    return add(C, mul(d, hit ? t : dist * 3));
  });
  const zi = geo.D + st.Lb * 1000;                                                // 店内の背景の平面(ブロックの裏面から Lb)
  let rect;
  if (it.startsWith("photo:")) { const w = st.photo_w * 1000; rect = { cx: T[0], cy: T[1], w, h: w / (photoAspect || 1.5) }; }
  else if (it.startsWith("apple")) rect = { cx: T[0], cy: T[1], w: geo.apple, h: geo.apple };
  else { const g = geo.interior; rect = { cx: g.x0 + g.w / 2, cy: g.y0 + g.h / 2, w: g.w, h: g.h }; }
  let lamp = null;                                                                // 夜の街灯:平らな面なら glint_u, glint_v の点で正反射してカメラに届く向き
  if (st.env === "night" && +st.lamp_I > 0) {
    const lo = geo.b + geo.e, hi = geo.W - geo.b - geo.e;
    const G = [geo.target[0] * P + lo + st.glint_u * (hi - lo), geo.target[1] * P + lo + st.glint_v * (hi - lo), 0];
    const v = norm(sub(G, C));
    lamp = { G, dir: [v[0], v[1], -v[2]] };
  }
  return { P, T, C, f, aspect, corners, zi, rect, lamp, frameW: frame, frameH: frame / aspect };
}

// ---- 街側の景色(gbsim/photo.py の env_day / env_night と同じ式。夜は見やすく明るくしてある) ----
const domeVert = `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const domeFrag = `
uniform float night, bel, bsoft, wc; varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir); d.z = -d.z;                 // Python の向き
  float el = d.y, az = atan(d.x, -d.z); vec3 c;
  if (night > 0.5) { c = (0.008 + 0.02 * exp(-abs(el) / 0.15)) * vec3(1.0, 0.9, 1.3) * 3.5; }
  else {
    float n = sin(az * 9.0 + 1.3) * sin(el * 13.0) + 0.5 * sin(az * 23.0 - el * 17.0);
    vec3 sky = (vec3(0.70, 0.80, 1.00) + 0.25 * clamp(1.0 - el * 1.6, 0.0, 1.0)) * (1.15 + 0.12 * n);
    float win = (mod(az * 40.0, 1.0) < 0.55 && mod(el * 30.0, 1.0) < 0.5) ? 1.0 : 0.0;
    vec3 bld = vec3(0.30, 0.33, 0.40) * (1.0 - wc + 2.0 * wc * win) + 0.06 * n;
    float t = 1.0 / (1.0 + exp(clamp(-(el - bel - 0.06 * sin(az * 5.0)) / bsoft, -60.0, 60.0)));
    c = (sky * t + bld * (1.0 - t)) * 0.75;
  }
  gl_FragColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

function label(text, cls = "") {
  const e = document.createElement("div"); e.className = "v3lab " + cls; e.textContent = text;
  return new CSS2DObject(e);
}
function lines(pts, color, opacity = 1, dashed = false) {
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.1, gapSize: 0.07, transparent: true, opacity })
                   : new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  const l = new THREE.LineSegments(g, m);
  if (dashed) l.computeLineDistances();
  return l;
}
const seg = (a, b) => [a, b];

export function createView(el, geo, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.appendChild(renderer.domElement);
  const css = new CSS2DRenderer(); css.domElement.className = "v3css"; el.appendChild(css.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 1, 0.02, 1000);
  const ctl = new OrbitControls(cam, renderer.domElement);
  ctl.maxDistance = R_DOME * 0.6;
  let raf = 0;
  const render = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderer.render(scene, cam); css.render(scene, cam); }); };
  ctl.addEventListener("change", render);

  // 街側の景色(球の内側)
  const domeMat = new THREE.ShaderMaterial({ vertexShader: domeVert, fragmentShader: domeFrag, side: THREE.BackSide, depthWrite: false,
    uniforms: { night: { value: 0 }, bel: { value: 0.2 }, bsoft: { value: 0.01 }, wc: { value: 0 } } });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(R_DOME, 96, 48), domeMat);
  dome.renderOrder = -1; scene.add(dome);

  // ブロックの壁(17×17)。前面が z = 0、厚さ D だけ店内側
  const P = geo.W + geo.J, n = geo.n, D = geo.D / 1000;
  const face = [], edge = [];        // ブロックの前面(半透明)と縁の線。箱を重ねると奥が見えなくなるので前面だけ
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x0 = i * P, y0 = j * P;
    const q = [[x0, y0], [x0 + geo.W, y0], [x0 + geo.W, y0 + geo.W], [x0, y0 + geo.W]].map(([x, y]) => V([x, y, 0]));
    face.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    edge.push(q[0], q[1], q[1], q[2], q[2], q[3], q[3], q[0]);
  }
  const wall = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(face),
    new THREE.MeshBasicMaterial({ color: COL.wall, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
  const outer = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(n * P / 1000 - geo.J / 1000, n * P / 1000 - geo.J / 1000, D)),
    new THREE.LineBasicMaterial({ color: COL.edge, transparent: true, opacity: 0.8 }));
  outer.position.set((n * P - geo.J) / 2000, (n * P - geo.J) / 2000, -D / 2);
  scene.add(outer);
  scene.add(wall, lines(edge, COL.edge, 0.55));
  const wl = label(`ブロックの壁(${n}×${n} 個・1 個 ${geo.W / 10} cm 角、厚さ ${geo.D / 10} cm)`, "wall");
  wl.position.copy(V([n * P / 2, n * P + 150, 0])); scene.add(wl);

  const dyn = new THREE.Group(); scene.add(dyn);
  const photos = new Map();          // 写真の path → { tex, aspect } または読み込み中の Promise
  let last = null, fitted = false, mode = "oblique";

  function photo(path) {
    const c = photos.get(path);
    if (c && !(c instanceof Promise)) return c;
    if (!c && opts.photoURL) {
      photos.set(path, (async () => {
        try {
          const url = await opts.photoURL(path); if (!url) throw 0;
          const tex = await new THREE.TextureLoader().loadAsync(url);
          tex.colorSpace = THREE.SRGBColorSpace;
          photos.set(path, { tex, aspect: tex.image.width / tex.image.height });
        } catch { photos.set(path, { tex: null, aspect: null }); }
        if (last) update(last);
      })());
    }
    return null;
  }

  function clear() {
    for (const o of [...dyn.children]) {
      dyn.remove(o);
      o.traverse(x => { x.geometry?.dispose(); if (x.material && !x.userData.keep) x.material.dispose(); });
    }
  }

  function update(st, o = {}) {
    last = st; clear();
    if (o.refit) fitted = false;
    const it = String(st.interior), ph = it.startsWith("photo:") ? photo(it.slice(6)) : null;
    const L = layout(st, geo, ph?.aspect);
    const C = V(L.C), T = V(L.T), K = L.corners.map(V);
    const size = Math.max(C.distanceTo(T), 0.5), s = Math.min(Math.max(size * 0.035, 0.03), 0.9);

    // カメラ:本体+写る範囲(画像の四隅の光線と、それが壁に当たる範囲)
    const body = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.7, s * 1.2), new THREE.MeshBasicMaterial({ color: 0x333338 }));
    body.position.copy(C); body.lookAt(T); body.translateZ(-s * 0.6); dyn.add(body);
    dyn.add(lines(K.flatMap(k => seg(C, k)), COL.cam, 0.9));
    dyn.add(lines([0, 1, 2, 3].flatMap(i => seg(K[i], K[(i + 1) % 4])).map(p => p.clone().setZ(p.z + 0.004)), COL.cam));
    const fill = new THREE.BufferGeometry().setFromPoints([K[0], K[1], K[2], K[0], K[2], K[3]].map(p => p.clone().setZ(p.z + 0.003)));
    dyn.add(new THREE.Mesh(fill, new THREE.MeshBasicMaterial({ color: COL.cam, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false })));
    dyn.add(lines(seg(C, T), COL.cam, 0.7, true));
    const cl = label("カメラ", "cam"); cl.position.copy(C).add(new THREE.Vector3(0, s * 1.2, 0)); dyn.add(cl);
    const dl = label(`${(+st.dist).toFixed(2)} m`, "dim"); dl.position.copy(C).lerp(T, 0.5); dyn.add(dl);
    const top = K[2].clone().lerp(K[3], 0.5);
    const fl = label(`写る範囲 ${(L.frameW / 1000).toFixed(2)}×${(L.frameH / 1000).toFixed(2)} m`, "cam"); fl.position.copy(top); dyn.add(fl);

    // 狙うブロック
    const t0 = [L.T[0] - geo.W / 2, L.T[1] - geo.W / 2], tq = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => V([t0[0] + a * geo.W, t0[1] + b * geo.W, -2]));
    dyn.add(lines([0, 1, 2, 3].flatMap(i => seg(tq[i], tq[(i + 1) % 4])), 0xffffff));

    // 店内の背景(ブロックの裏面から Lb の 1 枚の平面)
    const R = L.rect, pg = new THREE.PlaneGeometry(R.w / 1000, R.h / 1000);
    let mat, name = opts.label ? opts.label("interior", it) : it;
    if (ph?.tex) { mat = new THREE.MeshBasicMaterial({ map: ph.tex, side: THREE.DoubleSide }); mat.userData.keep = false; }
    else if (it.startsWith("photo:")) mat = new THREE.MeshBasicMaterial({ color: 0x777777, side: THREE.DoubleSide });
    else if (it.startsWith("apple")) mat = new THREE.MeshBasicMaterial({ color: 0xf2f2f0, side: THREE.DoubleSide });
    else mat = new THREE.MeshBasicMaterial({ color: INT_COL[it] || "#555", side: THREE.DoubleSide });
    const plane = new THREE.Mesh(pg, mat); plane.position.copy(V([R.cx, R.cy, L.zi])); dyn.add(plane);
    if (it.startsWith("apple")) {
      const ap = new THREE.Mesh(new THREE.CircleGeometry(st.apple_r / 100, 48), new THREE.MeshBasicMaterial({ color: 0xc0281c, side: THREE.DoubleSide }));
      ap.position.copy(V([L.T[0], L.T[1], L.zi - 2])); dyn.add(ap);
    }
    const pl = label("店内の背景:" + name + (ph?.tex === undefined && it.startsWith("photo:") ? "(読み込み中)" : ""), "int");
    pl.position.copy(V([R.cx, R.cy + R.h / 2, L.zi])); dyn.add(pl);
    const back = V([L.T[0], L.T[1], geo.D]), onp = V([L.T[0], L.T[1], L.zi]);
    if (+st.Lb > 0) {
      dyn.add(lines(seg(back, onp), 0xffffff, 0.8, true));
      const bl = label(`奥へ ${(+st.Lb).toFixed(2)} m`, "dim"); bl.position.copy(back).lerp(onp, 0.5); dyn.add(bl);
    }

    // 街側:昼は空と向かいの建物(球に貼った景色)、夜は街灯の向きと光の道筋
    domeMat.uniforms.night.value = st.env === "night" ? 1 : 0;
    domeMat.uniforms.bel.value = +st.bld_el; domeMat.uniforms.bsoft.value = +st.bld_soft; domeMat.uniforms.wc.value = +st.win_c;
    dome.position.copy(T);
    if (st.env === "day") {
      const at = (el) => T.clone().add(new THREE.Vector3(0, Math.sin(el), Math.cos(el)).multiplyScalar(R_DOME * 0.5));
      const bl = label("向かいの建物(映り込む)", "env"); bl.position.copy(at(+st.bld_el * 0.5)); dyn.add(bl);
      const sl = label("空", "env"); sl.position.copy(at(+st.bld_el + 0.3)); dyn.add(sl);
    }
    if (L.lamp) {
      const G = V(L.lamp.G), far = lampFar(L, size);
      dyn.add(lines([...seg(far, G), ...seg(G, C)], COL.lamp, 0.95));
      const sun = new THREE.Mesh(new THREE.SphereGeometry(s * 0.8, 16, 12), new THREE.MeshBasicMaterial({ color: COL.lamp }));
      sun.position.copy(far); dyn.add(sun);
      const ll = label("街灯(実際はずっと遠く)", "lamp"); ll.position.copy(far).add(new THREE.Vector3(0, s * 1.5, 0)); dyn.add(ll);
    }

    if (opts.info) opts.info.innerHTML = info(st, L, name);
    if (!fitted) { fitted = true; view(mode); }
    render();
  }

  function lampFar(L, size) {        // 街灯を描く位置(実際は無限遠。光が来る向きに少し離して置く)
    return V(L.lamp.G).add(V(L.lamp.dir).normalize().multiplyScalar(Math.max(size * 0.9, 1.5)));
  }

  function info(st, L, name) {
    const dx = (L.C[0] - L.T[0]) / 1000, dy = (L.C[1] - L.T[1]) / 1000, dz = -(L.C[2]) / 1000;
    const f = (v) => Math.abs(v).toFixed(2);
    const lr = Math.abs(dx) < 0.005 ? "左右は真ん中" : (dx > 0 ? "右へ " : "左へ ") + f(dx) + " m";
    const ud = Math.abs(dy) < 0.005 ? "高さは同じ" : (dy > 0 ? "上へ " : "下へ ") + f(dy) + " m";
    const nb = (v) => (v / L.P).toFixed(1);
    return `<b>カメラ</b>:狙ったブロックの中心から ${lr}・${ud}・街側へ ${f(dz)} m(まっすぐの距離 ${(+st.dist).toFixed(2)} m)<br>` +
      `<b>写る範囲</b>:幅 ${(L.frameW / 1000).toFixed(2)} m × 高さ ${(L.frameH / 1000).toFixed(2)} m(ブロック 約 ${nb(L.frameW)} × ${nb(L.frameH)} 個分)<br>` +
      `<b>店内の背景</b>:${name}。ブロックの裏面から ${(+st.Lb).toFixed(2)} m 奥` +
      (String(st.interior).startsWith("photo:") ? `、写真の幅 ${(+st.photo_w).toFixed(2)} m` : "") + "<br>" +
      (st.env === "night" ? (L.lamp ? "<b>街灯</b>:黄色の線のように、ガラスの表面で反射してカメラに届く(平らな面のときの道筋)" : "<b>街灯</b>:なし(明るさ 0)")
                          : `<b>向かいの建物</b>:ガラスに映る、空との境目の角度 ${(+st.bld_el / DEG).toFixed(1)}°`) +
      `<br><span class="v3leg">ドラッグで回す・ホイール/ピンチで寄る・右ドラッグで移動。オレンジ = カメラと写る範囲、白枠 = 狙ったブロック</span>`;
  }

  // 視点:斜め(全体)・横から・上から・カメラから
  function view(m) {
    mode = m; if (!last) return;
    const L = layout(last, geo, null), C = V(L.C), T = V(L.T);
    if (m === "camera") {
      const d = +last.dist * 1000, th = Math.max(L.frameH / 2 / d, L.frameW / 2 / d / cam.aspect) * 1.06;   // 写る範囲が全部入る画角
      cam.fov = Math.min(Math.max(2 * Math.atan(th) / DEG, 5), 120);
      cam.position.copy(C); ctl.target.copy(T);
    } else {
      cam.fov = 45;
      const pts = [C, T, V([L.T[0], L.T[1], L.zi]), ...L.corners.map(V)];
      if (L.lamp) pts.push(V(L.lamp.G), lampFar(L, Math.max(C.distanceTo(T), 0.5)));
      const sph = new THREE.Box3().setFromPoints(pts).getBoundingSphere(new THREE.Sphere());
      const dir = { oblique: [0.95, 0.55, 1.0], side: [1, 0.03, 0.0], top: [0.0, 1, 0.03] }[m] || [1, 0.6, 1];
      const r = Math.max(sph.radius, 0.6);
      ctl.target.copy(sph.center);
      const half = Math.atan(Math.tan(cam.fov * DEG / 2) * Math.min(1, cam.aspect));   // 縦横の狭いほうの画角に収める
      cam.position.copy(sph.center).add(new THREE.Vector3(...dir).normalize().multiplyScalar(Math.min(r / Math.sin(half) * 1.1, ctl.maxDistance)));
    }
    cam.updateProjectionMatrix(); ctl.update(); render();
  }

  function resize() {
    const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h); css.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); render();
  }
  new ResizeObserver(resize).observe(el); resize();
  return { update, view, resize };
}
