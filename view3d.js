// 3D 配置:カメラ・ブロックの壁・店内・街側の景色の位置関係を描く(three.js)。手元版と公開版で共通。
// 店内と街側の景色は、描画と同じ Python(studio.scene_textures)で作った本物の画像を貼る。
// 寸法は studio.geometry()、カメラの置き方・写る範囲・街灯の向きは gbsim/photo.py の _camera / scene_setup と同じ式。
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
const ACC = 0xff8a3d, LAMP = 0xf0b030, BG = 0xf4f4f2;
const MAXD = 90;                                      // 視点の最大距離 [m]

// ---- 画面の値 → 配置(mm)。gbsim/photo.py と同じ式 ----
export function layout(st, geo, rect) {
  const P = geo.W + geo.J;
  const T = [geo.target[0] * P + geo.W / 2, geo.target[1] * P + geo.W / 2, 0];        // 狙うブロックの中心
  const yaw = +st.yaw * DEG, pitch = +st.pitch * DEG, dist = +st.dist * 1000, frame = +st.frame * 1000;
  const C = [T[0] + dist * Math.sin(yaw) * Math.cos(pitch), T[1] - dist * Math.sin(pitch), T[2] - dist * Math.cos(yaw) * Math.cos(pitch)];
  const f = norm(sub(T, C)), r = norm(cross([0, 1, 0], f)), u = cross(f, r);
  const it = String(st.interior);
  let aspect = 1;                                                                 // 画像の横/縦(studio.aspect_of と同じ決め方)
  if (st.aspect === "auto") aspect = (it.startsWith("photo:") || it.startsWith("upload:")) && rect ? rect.w / rect.h : 1;   // upload: = 見る人が読み込んだ写真
  else { const [w, h] = (st.aspect + ":1").split(":"); aspect = +w / +h; }
  const hw = frame / 2 / dist, hh = hw / aspect;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {        // 画像の四隅の光線が壁の前面に当たる点
    const d = norm(add(f, add(mul(r, sx * hw), mul(u, sy * hh))));
    const t = (-0.5 - C[2]) / d[2], hit = d[2] > 1e-6 && isFinite(t) && t < dist * 50;
    return add(C, mul(d, hit ? t : dist * 3));
  });
  const zi = geo.D + st.Lb * 1000;                                                // 店内の平面(ブロックの裏面から Lb)
  let lamp = null;                                                                // 夜の街灯:平らな面なら glint_u, glint_v の点で正反射してカメラに届く向き
  if (st.env === "night" && +st.lamp_I > 0) {
    const lo = geo.b + geo.e, hi = geo.W - geo.b - geo.e;
    const G = [geo.target[0] * P + lo + st.glint_u * (hi - lo), geo.target[1] * P + lo + st.glint_v * (hi - lo), 0];
    const v = norm(sub(G, C));
    lamp = { G, dir: [v[0], v[1], -v[2]] };
  }
  return { P, T, C, aspect, corners, zi, lamp, frameW: frame, frameH: frame / aspect };
}

// 街側の景色:正距円筒の画像(studio.scene_textures の env。横 = 方位 atan(x, z)、0° が街側の正面)を、
// three.js の映り込み用の環境(横 = atan(z, x))に並べ替える:左右を反転して 3/4 周ずらす
function envTexture(img) {
  const W = img.width, H = img.height, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"); x.translate(W, 0); x.scale(-1, 1);          // 反転:F(u) = img(1 − u)
  x.drawImage(img, 0.75 * W, 0); x.drawImage(img, -0.25 * W, 0);            // out(u) = F(u + 0.75)
  const t = new THREE.CanvasTexture(c);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function dim(text) {
  const e = document.createElement("div"); e.className = "v3lab"; e.textContent = text;
  return new CSS2DObject(e);
}
function lines(pts, color, opacity = 1, dashed = false) {
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.08, gapSize: 0.06, transparent: true, opacity })
                   : new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  const l = new THREE.LineSegments(g, m);
  if (dashed) l.computeLineDistances();
  return l;
}
const seg = (a, b) => [a, b];
const loadTex = (b64) => new THREE.TextureLoader().loadAsync("data:image/jpeg;base64," + b64);

// カメラの模型(大きさ 1 = 本体の幅)。+z がレンズの向き
function cameraModel() {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.55, metalness: 0.2 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.4, metalness: 0.4 });
  const silver = new THREE.MeshStandardMaterial({ color: 0xb8b8bc, roughness: 0.3, metalness: 0.8 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x3a5a8c, roughness: 0.05, metalness: 0.6, emissive: 0x0a1424 });
  const box = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); return o; };
  const cyl = (r, l, m, z) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 40), m); o.rotation.x = Math.PI / 2; o.position.set(0, 0, z); g.add(o); return o; };
  box(1.0, 0.62, 0.36, body, 0, 0, -0.18);                 // 本体
  box(0.34, 0.2, 0.3, body, 0, 0.4, -0.2);                 // ファインダーの出っ張り
  box(0.2, 0.5, 0.14, dark, -0.4, -0.02, 0.05);            // グリップ
  const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 24), silver); btn.position.set(-0.36, 0.33, -0.12); g.add(btn);   // シャッター
  cyl(0.27, 0.12, silver, 0.06);                           // レンズの付け根
  cyl(0.25, 0.42, dark, 0.32);                             // レンズの筒
  cyl(0.265, 0.06, dark, 0.5);                             // レンズの先
  cyl(0.2, 0.01, glass, 0.535);                            // レンズのガラス
  return g;
}

function glowSprite(rgb = [1, 0.85, 0.5]) {      // 光源:光って見える丸(白地でも見えるよう通常の重ね方)
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const x = c.getContext("2d"), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  const col = rgb.map(v => Math.round(Math.min(1, v) * 255)).join(",");
  gr.addColorStop(0, "rgba(255,255,250,1)"); gr.addColorStop(0.18, `rgba(${col},1)`); gr.addColorStop(0.45, `rgba(${col},0.35)`); gr.addColorStop(1, `rgba(${col},0)`);
  x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthWrite: false }));
}

export function createView(el, geo) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.appendChild(renderer.domElement);
  const css = new CSS2DRenderer(); css.domElement.className = "v3css"; el.appendChild(css.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color(BG);
  const cam = new THREE.PerspectiveCamera(40, 1, 0.02, 1000);
  const ctl = new OrbitControls(cam, renderer.domElement);
  ctl.maxDistance = MAXD;
  let raf = 0;
  const render = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderer.render(scene, cam); css.render(scene, cam); }); };
  ctl.addEventListener("change", render);
  // ライティング(描画と同じ光):昼は空の明るさ、夜は街灯など。店内から透ける光は裏から当てる
  const hemi = new THREE.HemisphereLight(0xffffff, 0x707074, 1.6); scene.add(hemi);
  const sky = new THREE.DirectionalLight(0xffffff, 1.0); scene.add(sky, sky.target);
  const back = new THREE.DirectionalLight(0xffcc88, 0.0); scene.add(back, back.target);
  const lampLights = [], bulbs = new THREE.Group(); scene.add(bulbs);
  let lights = null;                  // studio.scene_textures の env(night・sky・lamps)と int(mean)

  // ブロックの壁(17×17):ガラスのブロック(半透明)と、暗い金属の目地。前面が z = 0、厚さ D だけ店内側
  const P = geo.W + geo.J, n = geo.n, D = geo.D / 1000, Wm = geo.W / 1000, Jm = geo.J / 1000, span = n * P / 1000;
  // ブロック:表と裏はガラス(透過・屈折・少し緑がかる・街側の景色が映る)、側面は鏡(実物と光学モデルどおり金属の塗装)
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xf0faf7, metalness: 0, roughness: 0.1, transmission: 0.93, thickness: 0.03, ior: 1.5,
    attenuationColor: new THREE.Color(0.7, 0.88, 0.82), attenuationDistance: 0.12,
    specularIntensity: 1, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.6 });
  const mirror = new THREE.MeshStandardMaterial({ color: 0xd6d6d6, metalness: 1, roughness: 0.12, envMapIntensity: 1.2 });
  const blocks = new THREE.InstancedMesh(new THREE.BoxGeometry(Wm, Wm, D), [mirror, mirror, mirror, mirror, glass, glass], n * n);
  const m4 = new THREE.Matrix4();
  for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < n; j++, k++)
    blocks.setMatrixAt(k, m4.makeTranslation((i * P + geo.W / 2) / 1000, (j * P + geo.W / 2) / 1000, -D / 2));
  const joints = new THREE.Group(), jm = new THREE.MeshStandardMaterial({ color: 0x6c6c72, roughness: 0.45, metalness: 0.6 });
  const bar = (w, h, x, y) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, D), jm); o.position.set(x, y, -D / 2); joints.add(o); };
  for (let i = 0; i < n; i++) {
    const c = (i * P + geo.W + geo.J / 2) / 1000;
    bar(Jm, span + Jm, c, span / 2 - Jm / 2); bar(span + Jm, Jm, span / 2 - Jm / 2, c);
  }
  bar(Jm, span + Jm, -Jm / 2, span / 2 - Jm / 2); bar(span + Jm, Jm, span / 2 - Jm / 2, -Jm / 2);   // 左端・下端の枠
  scene.add(joints, blocks);

  // 店内の平面(画像が届くまでは灰色)
  const intMat = new THREE.MeshBasicMaterial({ color: 0x555555, side: THREE.DoubleSide });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), intMat); scene.add(plane);
  let rect = null;                    // 店内の画像の範囲 [mm](studio.scene_textures の int)

  const camModel = cameraModel(); scene.add(camModel);
  const bulb = glowSprite([1, 0.82, 0.45]); scene.add(bulb);
  const dyn = new THREE.Group(); scene.add(dyn);
  let last = null, fitted = false, mode = "side";

  function clear() {
    for (const o of [...dyn.children]) { dyn.remove(o); o.traverse(x => { x.geometry?.dispose(); x.material?.dispose(); }); }
  }
  const camSize = (L) => Math.min(Math.max(0.1 * Math.hypot(...sub(L.C, L.T)) / 1000, 0.24), 3);   // カメラの模型の大きさ [m]

  function update(st, o = {}) {
    last = st; if (o.refit) fitted = false; clear();
    const L = layout(st, geo, rect), C = V(L.C), T = V(L.T), K = L.corners.map(V), s = camSize(L);

    // カメラ:模型と、写る範囲(画像の四隅の光線と、それが壁に当たる枠)
    camModel.scale.setScalar(s); camModel.position.copy(C); camModel.lookAt(T);
    dyn.add(lines(K.flatMap(k => seg(C, k)), ACC, 0.55));
    const lift = (p) => p.clone().setZ(p.z + 0.004);
    dyn.add(lines([0, 1, 2, 3].flatMap(i => seg(lift(K[i]), lift(K[(i + 1) % 4]))), ACC));
    const fill = new THREE.BufferGeometry().setFromPoints([K[0], K[1], K[2], K[0], K[2], K[3]].map(lift));
    dyn.add(new THREE.Mesh(fill, new THREE.MeshBasicMaterial({ color: ACC, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false })));
    dyn.add(lines(seg(C, T), 0xffffff, 0.5, true));
    const dl = dim(`${(+st.dist).toFixed(2)} m`); dl.position.copy(C).lerp(T, 0.5); dyn.add(dl);
    const fl = dim(`${(L.frameW / 1000).toFixed(2)} m`); fl.position.copy(K[2]).lerp(K[3], 0.5); dyn.add(fl);

    // 店内の平面
    const R = rect || { x0: L.T[0] - 1500, y0: L.T[1] - 1500, w: 3000, h: 3000 };
    plane.scale.set(R.w / 1000, R.h / 1000, 1); plane.position.copy(V([R.x0 + R.w / 2, R.y0 + R.h / 2, L.zi]));
    if (+st.Lb > 0.01) {
      const back = V([L.T[0], L.T[1], geo.D]), onp = V([L.T[0], L.T[1], L.zi]);
      dyn.add(lines(seg(back, onp), 0xffffff, 0.6, true));
      const bl = dim(`${(+st.Lb).toFixed(2)} m`); bl.position.copy(back).lerp(onp, 0.5); dyn.add(bl);
    }

    // 夜の街灯:光る丸と、ガラスで反射してカメラに届く道筋(平らな面のとき)
    bulb.visible = !!L.lamp;
    if (L.lamp) {
      const G = V(L.lamp.G), far = lampFar(L);
      bulb.position.copy(far); bulb.scale.setScalar(s * 2.2);
      dyn.add(lines([...seg(far, G), ...seg(G, C)], LAMP, 0.7));
    }
    placeLights(L, T, s);
    if (!fitted || mode === "camera") { fitted = true; view(mode); }   // カメラ視点はつまみに合わせて動く
    render();
  }
  // 光源の置き場所:向き(無限遠)に、狙うブロックから少し離して置く
  function placeLights(L, T, s) {
    const size = Math.max(C3(L).distanceTo(T), 0.5), rb = Math.min(Math.max(size * 0.6, 1.5), 8);
    sky.position.copy(T).add(new THREE.Vector3(0.3, 1, 0.8)); sky.target.position.copy(T);
    back.position.copy(T).add(new THREE.Vector3(0, 0.2, -1)); back.target.position.copy(T);
    lampLights.forEach((l, i) => {
      const d = V(l.userData.dir).normalize();
      l.position.copy(T).add(d.clone().multiplyScalar(10)); l.target.position.copy(T);
      const b = bulbs.children[i]; if (b) { b.position.copy(T).add(d.multiplyScalar(rb)); b.scale.setScalar(s * l.userData.size); }
    });
  }
  const C3 = (L) => V(L.C);
  function setLighting() {
    for (const l of lampLights) { scene.remove(l, l.target); l.dispose(); }
    lampLights.length = 0;
    for (const b of [...bulbs.children]) { bulbs.remove(b); b.material.map.dispose(); b.material.dispose(); }
    const env = lights?.env, intm = lights?.int;
    if (env?.night) {                // 夜:暗い空+街灯などの光源(いちばん強い街灯は道筋つきで別に描く)
      hemi.color.setRGB(0.55, 0.6, 0.85); hemi.groundColor.setRGB(0.15, 0.15, 0.18); hemi.intensity = 0.35; sky.intensity = 0;
      env.lamps.forEach((lp, i) => {
        if (lp.I <= 0) return;
        const l = new THREE.DirectionalLight(new THREE.Color(...lp.color), Math.min(2.2, 0.9 * Math.log10(1 + lp.I)));
        l.userData = { dir: lp.dir, size: 0.6 + 0.45 * Math.log10(1 + lp.I) };
        lampLights.push(l); scene.add(l, l.target);
        if (i > 0 && lp.w < 0.1) { const b = glowSprite(lp.color); bulbs.add(b); } else bulbs.add(new THREE.Object3D());
      });
    } else {                         // 昼:空の明るさと色
      const c = env?.sky || [0.8, 0.85, 1], m = Math.max(...c);
      hemi.color.setRGB(c[0] / m, c[1] / m, c[2] / m); hemi.groundColor.setRGB(0.45, 0.46, 0.5); hemi.intensity = 0.9; sky.intensity = 0.8;
    }
    if (intm) {                      // 店内から透ける光(店内の平均の色・明るさ)
      const m = Math.max(...intm, 1e-3), lum = 0.2126 * intm[0] + 0.7152 * intm[1] + 0.0722 * intm[2];
      back.color.setRGB(intm[0] / m, intm[1] / m, intm[2] / m); back.intensity = Math.min(2, 2.5 * lum);
    }
  }

  function lampFar(L) {        // 街灯を描く位置(実際は無限遠。光が来る向きに少し離して置く)
    const size = Math.max(Math.hypot(...sub(L.C, L.T)) / 1000, 0.5);
    return V(L.lamp.G).add(V(L.lamp.dir).normalize().multiplyScalar(Math.min(Math.max(size * 0.6, 1.5), 8)));
  }

  // 本物の画像(店内・街側の景色)を受け取って貼る
  async function setTextures(data) {
    if (!data) return;
    if (data.glass) {                // ガラスの表面の凹凸(描画と同じブロックの表面の傾き)
      const t = await loadTex(data.glass.img);
      glass.normalMap?.dispose(); glass.normalMap = t; glass.clearcoatNormalMap = t;
      glass.normalScale.set(1, 1); glass.clearcoatNormalScale.set(1, 1); glass.needsUpdate = true;
    }
    if (data.int) {
      const t = await loadTex(data.int.img); t.colorSpace = THREE.SRGBColorSpace;
      intMat.map?.dispose(); intMat.map = t; intMat.color.set(0xffffff); intMat.needsUpdate = true;
      rect = { x0: data.int.x0, y0: data.int.y0, w: data.int.w, h: data.int.h };
    }
    if (data.env) {
      const t = await loadTex(data.env.img), e = envTexture(t.image); t.dispose();
      scene.environment?.dispose(); scene.environment = e;                 // ガラス・目地・カメラに街側の景色が映る
    }
    lights = { env: data.env ? { night: data.env.night, sky: data.env.sky, lamps: data.env.lamps } : lights?.env, int: data.int ? data.int.mean : lights?.int };
    setLighting();
    if (last) update(last);
  }

  // 視点:全体(斜め)・横から・上から・カメラから
  function view(m) {
    mode = m; if (!last) return;
    const L = layout(last, geo, rect), C = V(L.C), T = V(L.T);
    if (m === "camera") {
      const d = +last.dist * 1000, th = Math.max(L.frameH / 2 / d, L.frameW / 2 / d / cam.aspect) * 1.06;   // 写る範囲が全部入る画角
      cam.fov = Math.min(Math.max(2 * Math.atan(th) / DEG, 5), 120);
      cam.position.copy(C); ctl.target.copy(T); camModel.visible = false;
    } else {
      camModel.visible = true; cam.fov = 40;
      const s = camSize(L), pts = [C, T, V([L.T[0], L.T[1], L.zi]), ...L.corners.map(V)];
      pts.push(C.clone().addScalar(s), C.clone().addScalar(-s));
      if (L.lamp) pts.push(V(L.lamp.G), lampFar(L));
      const sph = new THREE.Box3().setFromPoints(pts).getBoundingSphere(new THREE.Sphere());
      const dir = { oblique: [0.95, 0.5, 1.0], side: [1, 0.03, 0.0], top: [0.0, 1, 0.03] }[m] || [1, 0.6, 1];
      const r = Math.max(sph.radius, 0.6), half = Math.atan(Math.tan(cam.fov * DEG / 2) * Math.min(1, cam.aspect));
      ctl.target.copy(sph.center);
      cam.position.copy(sph.center).add(new THREE.Vector3(...dir).normalize().multiplyScalar(Math.min(r / Math.sin(half) * 1.05, ctl.maxDistance)));
    }
    cam.updateProjectionMatrix(); ctl.update(); render();
  }

  function resize() {
    const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h); css.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); render();
  }
  new ResizeObserver(resize).observe(el); resize();
  return { update, view, resize, setTextures };
}
