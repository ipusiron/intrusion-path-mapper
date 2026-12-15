/* Day083 - Intrusion Path Mapper（画面の処理）
   - D3.js の force レイアウトでマップを描く（D3 は vendor/ に自己ホスト）
   - 計算（検証・正規化・Yen の K 最短経路・指標）は ipm-core.js、文言は ipm-messages.js
   - 成功確率の高い順／コストの低い順で経路を並べ、ハイライトとアニメーションで見せる
   - マップの編集、JSON のインポート／エクスポート
*/

import * as core from "./ipm-core.js";
import { MESSAGES } from "./ipm-messages.js";

const svg = d3.select("#graph");
const canvasWrap = document.querySelector(".canvas-wrap");
const width = () => svg.node().clientWidth;
const height = () => svg.node().clientHeight;

let data = null;            // {meta, nodes:[{id,label,label_en?,type,vuln,importance,color?}], edges:[{source,target,weight}], attack_goals}
let sim = null;
let zoomLayer = null;
let linkSel = null;
let hitSel = null;
let nodeSel = null;
let locale = "ja";

// UI elements
const presetSelect = document.getElementById("presetSelect");
const loadPresetBtn = document.getElementById("loadPresetBtn");
const startSelect = document.getElementById("startSelect");
const goalSelect  = document.getElementById("goalSelect");
const rankModeSelect = document.getElementById("rankMode");
const analyzeBtn  = document.getElementById("analyzeBtn");
const nodePenaltyInput = document.getElementById("nodePenalty");
const kPathsInput = document.getElementById("kPaths");
const pathsListEl = document.getElementById("pathsList");
const resultsSummaryEl = document.getElementById("resultsSummary");
const commonNodesEl = document.getElementById("commonNodes");
const impactEl = document.getElementById("impact");
const impactCut = document.getElementById("impactCut");
const impactListTitle = document.getElementById("impactListTitle");
const impactList = document.getElementById("impactList");
const targetRiskEl = document.getElementById("targetRisk");
const targetRiskNote = document.getElementById("targetRiskNote");
const targetRiskList = document.getElementById("targetRiskList");
const dimOthersInput = document.getElementById("dimOthers");
const nodeInfoEl  = document.getElementById("nodeInfo");
const exportBtn   = document.getElementById("exportBtn");
const fileInput   = document.getElementById("fileInput");
const nodePopup   = document.getElementById("nodePopup");
const statusMsg   = document.getElementById("statusMsg");
const langToggle  = document.getElementById("langToggle");
const fitBtn      = document.getElementById("fitBtn");

// 通知UI
const presetNotification = document.getElementById("presetNotification");
const presetNotificationTitle = document.getElementById("presetNotificationTitle");
const presetNotificationDetail = document.getElementById("presetNotificationDetail");
const presetNotificationClose = document.getElementById("presetNotificationClose");

// 編集UI要素
const addNodeBtn = document.getElementById("addNodeBtn");
const addEdgeBtn = document.getElementById("addEdgeBtn");
const nodeEditPanel = document.getElementById("nodeEditPanel");
const editNodeBtn = document.getElementById("editNodeBtn");
const deleteNodeBtn = document.getElementById("deleteNodeBtn");

const nodeDialog = document.getElementById("nodeDialog");
const nodeDialogTitle = document.getElementById("nodeDialogTitle");
const nodeDialogError = document.getElementById("nodeDialogError");
const nodeDialogId = document.getElementById("nodeDialogId");
const nodeDialogLabel = document.getElementById("nodeDialogLabel");
const nodeDialogLabelEn = document.getElementById("nodeDialogLabelEn");
const nodeDialogType = document.getElementById("nodeDialogType");
const nodeDialogVuln = document.getElementById("nodeDialogVuln");
const nodeDialogImportance = document.getElementById("nodeDialogImportance");
const nodeDialogColor = document.getElementById("nodeDialogColor");
const nodeDialogColorAuto = document.getElementById("nodeDialogColorAuto");
const nodeDialogColorReset = document.getElementById("nodeDialogColorReset");
const nodeDialogSave = document.getElementById("nodeDialogSave");
const nodeDialogCancel = document.getElementById("nodeDialogCancel");

const edgeDialog = document.getElementById("edgeDialog");
const edgeDialogError = document.getElementById("edgeDialogError");
const edgeDialogSource = document.getElementById("edgeDialogSource");
const edgeDialogTarget = document.getElementById("edgeDialogTarget");
const edgeDialogWeight = document.getElementById("edgeDialogWeight");
const edgeDialogSave = document.getElementById("edgeDialogSave");
const edgeDialogTitle = document.getElementById("edgeDialogTitle");
const edgeDialogBoth = document.getElementById("edgeDialogBoth");
const edgeDialogBothRow = document.getElementById("edgeDialogBothRow");
const edgeDialogCancel = document.getElementById("edgeDialogCancel");

let currentPaths = []; // 探索の結果（findPaths の戻り値）
let currentMode = "prob"; // 結果を出したときの並べ方
let resultsShown = false; // 探索を実行したか（到達できない結果も含む）
let riskStartId = null; // 目標ごとのリスクを求めた開始ノード
let impact = null; // 対策の効果 {cut, block}（blockImpact と minVertexCut の戻り値）
let lastSearch = null; // 直前の探索の条件 {sId, gId, mode, k, nodePenalty}（もしもで計算し直すときに使う）
const whatifOriginals = new Map(); // もしもで動かしたノードの元の値 id → {vuln, baseline}
let riskRows = []; // targetRisks の戻り値
const RISK_ROWS_SHOWN = 10;
let selectedPathIndex = 0; // 現在選択されている経路のインデックス
let selectedNode = null; // 現在選択されているノード
let editMode = null; // 'add' or 'edit'
let edgeEditKey = null; // 編集中のエッジ {source, target}（追加のときは null）
let notificationTimer = null;
let lastStatus = null; // 言語を切り替えたときに描き直すため、知らせの作り方を持っておく
let lastNotification = null;

/* ---------- 文言 ---------- */

const LOCALE_KEY = "ipm_locale";

function t(key, params = {}) {
  const dict = MESSAGES[locale] || MESSAGES.ja;
  const s = dict[key] ?? MESSAGES.ja[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

function labelOf(n) {
  return core.nodeLabel(n, locale);
}

function metaTitle(meta, fallback) {
  if (locale === "en" && meta.title_en) return meta.title_en;
  return meta.title || fallback;
}

function graphErrorText(err) {
  if (err instanceof core.GraphError) return t(`graph.${err.code}`, err.params);
  return String(err && err.message ? err.message : err);
}

/**
 * サイドバー上部の知らせ（kind: "info" | "error"）。build は文言を返す関数で、言語を切り替えると呼び直す。
 * 引数なしで消す。
 */
function showStatus(build = null, kind = "info") {
  lastStatus = build ? { build, kind } : null;
  const text = build ? build() : "";
  statusMsg.textContent = text;
  statusMsg.classList.toggle("is-error", kind === "error");
  statusMsg.hidden = !text;
}

function readSavedLocale() {
  try {
    return localStorage.getItem(LOCALE_KEY);
  } catch {
    return null; // ストレージが使えない環境でも動く
  }
}

function saveLocale(value) {
  try {
    localStorage.setItem(LOCALE_KEY, value);
  } catch {
    // 保存できなくても表示は切り替える
  }
}

/** 固定の文言（data-i18n・data-i18n-aria・data-i18n-title）を辞書から入れる */
function applyStaticText() {
  document.documentElement.lang = locale;
  document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-aria]").forEach(el => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
  document.querySelectorAll("[data-i18n-title]").forEach(el => { el.title = t(el.dataset.i18nTitle); });
}

/** 言語を切り替える。計算はし直さず、持っている結果を描き直すだけにする */
function setLocale(next) {
  locale = next === "en" ? "en" : "ja";
  applyStaticText();
  if (!data) return;
  buildUIOptions(data.nodes, { keepSelection: true });
  if (nodeSel) {
    nodeSel.attr("aria-label", d => `${labelOf(d)} (${d.id})`);
    nodeSel.select("text").text(d => labelOf(d));
  }
  renderNodeInfo(selectedNode);
  if (selectedNode && !nodePopup.hidden) showNodeInfo(selectedNode);
  if (resultsShown) {
    stopAnimation();
    renderKPathsResult();
    renderTargetRisks();
    renderImpact();
  } else {
    pathsListEl.replaceChildren(emptyState());
  }
  if (lastStatus) showStatus(lastStatus.build, lastStatus.kind);
  if (lastNotification && !presetNotification.hidden) renderNotification();
  if (nodeDialog.open) nodeDialogTitle.textContent = t(editMode === "add" ? "dialog.addTitle" : "dialog.editTitle");
  if (edgeDialog.open) setEdgeDialogMode();
  if (hitSel) hitSel.select("title").text(e => edgeTitle(e));
}

/* ---------- 読み込み ---------- */

function fallbackGraph() {
  return core.normalizeGraph({
    meta: { title: MESSAGES.ja["fallback.title"], title_en: MESSAGES.en["fallback.title"] },
    nodes: [
      { id: "ext", label: MESSAGES.ja["fallback.ext"], label_en: MESSAGES.en["fallback.ext"], type: "gateway", vuln: 1, importance: 0.1 },
      { id: "pc1", label: MESSAGES.ja["fallback.pc"], label_en: MESSAGES.en["fallback.pc"], type: "device", vuln: 0.6, importance: 0.4 },
      { id: "srv1", label: MESSAGES.ja["fallback.srv"], label_en: MESSAGES.en["fallback.srv"], type: "server", vuln: 0.5, importance: 0.9 }
    ],
    edges: [
      { source: "ext", target: "pc1", weight: 1.0 },
      { source: "pc1", target: "srv1", weight: 1.2 }
    ],
    attack_goals: ["srv1"]
  }).graph;
}

/** 新しいマップに差し替える。開始・目標は既定に戻し、結果と選択を消す */
function setGraph(graph) {
  data = graph;
  whatifOriginals.clear();
  selectedNode = null;
  buildUIOptions(data.nodes, { keepSelection: false });
  renderNodeInfo(null);
  drawGraph(data);
  resetResults();
}

async function loadSample(name) {
  const r = await fetch(`./sample-data/${name}.json`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return core.normalizeGraph(await r.json()).graph;
}

/* ---------- Helpers ---------- */

function buildUIOptions(nodes, { keepSelection = true } = {}) {
  const prevStart = startSelect.value;
  const prevGoal = goalSelect.value;
  startSelect.replaceChildren();
  goalSelect.replaceChildren();
  edgeDialogSource.replaceChildren();
  edgeDialogTarget.replaceChildren();

  nodes.forEach(n => {
    for (const sel of [startSelect, goalSelect, edgeDialogSource, edgeDialogTarget]) {
      const o = document.createElement("option");
      o.value = n.id;
      o.textContent = `${labelOf(n)} (${n.id})`;
      sel.appendChild(o);
    }
  });

  const ids = new Set(nodes.map(n => n.id));
  const def = core.defaultEndpoints(data);
  startSelect.value = keepSelection && ids.has(prevStart) ? prevStart : (def.start ?? "");
  goalSelect.value = keepSelection && ids.has(prevGoal) ? prevGoal : (def.goal ?? "");
}

function nodeRadius(d) {
  return 10 + d.importance * 10;
}

/**
 * マップを描く。fit=true（新しいマップ）は配置を先に計算して全体が収まる縮尺にする。
 * fit=false（編集のあと）は今の配置と縮尺を保ち、新しいノードだけを動かして落ち着かせる。
 */
function drawGraph(graphData, { fit = true } = {}) {
  stopAnimation();
  if (sim) sim.stop();
  svg.selectAll("*").remove();
  hidePopup();

  // 矢印は線の太さに比例させず一定の大きさにする（強調した経路は色だけ変える。CSS の marker-end で切り替え）
  const defs = svg.append("defs");
  for (const [id, fill] of [["arrow", "#8aa0b6"], ["arrow-hi", "#a3ffa8"]]) {
    defs.append("marker")
      .attr("id", id)
      .attr("viewBox","0 -5 10 10")
      .attr("refX",10).attr("refY",0)
      .attr("markerUnits","userSpaceOnUse")
      .attr("markerWidth",10).attr("markerHeight",10)
      .attr("orient","auto")
      .append("path").attr("d","M0,-5L10,0L0,5").attr("fill", fill);
  }

  // D3 は source/target をノードのオブジェクトに置き換えるので、描画用の写しを渡す（data.edges は ID のまま）
  const links = graphData.edges.map(e => ({ source: e.source, target: e.target, weight: e.weight }));

  // ズーム・パンはこの層に transform をかける（座標はシミュレーションの値のまま）
  zoomLayer = svg.append("g").attr("class", "zoom-layer").attr("transform", d3.zoomTransform(svg.node()));

  linkSel = zoomLayer.append("g").attr("class","links")
    .selectAll("line")
    .data(links)
    .enter()
    .append("line")
    .attr("class","link")
    .attr("stroke","#8aa0b6")
    .attr("marker-end","url(#arrow)");

  // 細い線はクリックしにくいので、透明で太い線を重ねてエッジの編集を開く（キーボードではノード情報の一覧から）
  hitSel = zoomLayer.append("g").attr("class","link-hits")
    .selectAll("line")
    .data(links)
    .enter()
    .append("line")
    .attr("class","link-hit")
    .on("click", (event, e) => {
      event.stopPropagation();
      openEdgeEdit(core.endpointId(e.source), core.endpointId(e.target));
    });
  hitSel.append("title").text(e => edgeTitle(e));

  const nodeG = zoomLayer.append("g").attr("class","nodes")
    .selectAll("g")
    .data(graphData.nodes, d => d.id)
    .enter()
    .append("g")
    .attr("class","node")
    .attr("tabindex", 0)
    .attr("role", "button")
    .attr("aria-label", d => `${labelOf(d)} (${d.id})`)
    .call(d3.drag()
      .on("start", dragstarted)
      .on("drag", dragged)
      .on("end", dragended));

  nodeG.append("circle")
    .attr("r", nodeRadius)
    .attr("fill", d => core.nodeColor(d));

  nodeG.append("text")
    .attr("dy", 3)
    .attr("x", d => 12 + d.importance * 4)
    .text(d => labelOf(d));

  nodeSel = nodeG;

  nodeG.on("click", (event, d) => {
    event.stopPropagation();
    showNodeInfo(d);
  });
  nodeG.on("keydown", (event, d) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      showNodeInfo(d);
    }
  });

  const hasNew = graphData.nodes.some(n => !Number.isFinite(n.x)); // 座標のないノード（追加したばかり）
  sim = d3.forceSimulation(graphData.nodes)
    .force("link", d3.forceLink(links).id(d=>d.id).distance(e=> 40 + Math.min(e.weight, 10)*30).strength(0.3))
    .force("charge", d3.forceManyBody().strength(-220))
    .force("center", d3.forceCenter(width()/2, height()/2))
    .force("collide", d3.forceCollide().radius(d=> 12 + d.importance*12))
    .stop();

  if (fit) {
    // 先に配置を計算してから描く（ノードが画面の外へ飛んでいかず、同じマップなら毎回同じ配置になる）
    for (let i = 0; i < 300; i++) sim.tick();
  }
  ticked();
  sim.on("tick", ticked);
  if (fit) fitView();
  else if (hasNew) sim.alpha(0.3).restart();

  function ticked() {
    // 線の終端を行き先の円の縁で止め、矢印の先端が円に隠れないようにする
    linkSel.each(function(d){
      const dx = d.target.x - d.source.x;
      const dy = d.target.y - d.source.y;
      const len = Math.hypot(dx, dy) || 1;
      const r = nodeRadius(d.target) + 2;
      d3.select(this)
        .attr("x1", d.source.x)
        .attr("y1", d.source.y)
        .attr("x2", d.target.x - dx / len * r)
        .attr("y2", d.target.y - dy / len * r);
    });

    hitSel
      .attr("x1", d => d.source.x)
      .attr("y1", d => d.source.y)
      .attr("x2", d => d.target.x)
      .attr("y2", d => d.target.y);

    nodeSel.attr("transform", d=>`translate(${d.x},${d.y})`);
  }
}

function nodeById(id) {
  return data.nodes.find(n => n.id === id);
}

function edgeTitle(e) {
  const from = nodeById(core.endpointId(e.source)), to = nodeById(core.endpointId(e.target));
  return t("edge.title", { from: from ? labelOf(from) : "", to: to ? labelOf(to) : "", w: e.weight });
}

// 画面の大きさが変わったら中心を合わせ直す（リスナーは1つだけ）
// ズーム・パン（ホイール・ピンチ・ドラッグ）。ダブルクリックでのズームは使わない
const zoom = d3.zoom()
  .scaleExtent([0.2, 4])
  .on("zoom", (event) => {
    if (zoomLayer) zoomLayer.attr("transform", event.transform);
    hidePopup();
  });
svg.call(zoom).on("dblclick.zoom", null);

/** ノード全体（右側のラベルを含む）が凡例を避けて収まる縮尺と位置にする */
function fitView() {
  if (!data || !data.nodes.length) return;
  const w = width(), h = height();
  if (!w || !h) return;
  const narrow = window.matchMedia("(max-width: 860px)").matches;
  const legend = document.querySelector(".graph-legend");
  const reserveBottom = narrow ? legend.offsetHeight + 16 : 0;
  const reserveRight = narrow ? 0 : legend.offsetWidth + 24;
  const xs = data.nodes.map(n => n.x), ys = data.nodes.map(n => n.y);
  const minX = Math.min(...xs) - 24, maxX = Math.max(...xs) + 96;
  const minY = Math.min(...ys) - 24, maxY = Math.max(...ys) + 24;
  const availW = Math.max(40, w - reserveRight - 32), availH = Math.max(40, h - reserveBottom - 32);
  const k = core.clamp(Math.min(availW / (maxX - minX), availH / (maxY - minY)), 0.2, 1.5);
  const tx = (w - reserveRight) / 2 - k * (minX + maxX) / 2;
  const ty = (h - reserveBottom) / 2 - k * (minY + maxY) / 2;
  svg.call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
}

// 画面の大きさが変わったら全体を表示し直す（リスナーは1つだけ）
let resizeTimer = null;
window.addEventListener("resize", ()=> {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(fitView, 150);
});

function dragstarted(event,d){
  if (!event.active) sim.alphaTarget(0.3).restart();
  d.fx = d.x; d.fy = d.y;
}
function dragged(event,d){
  d.fx = event.x; d.fy = event.y;
}
function dragended(event,d){
  if (!event.active) sim.alphaTarget(0);
  d.fx = null; d.fy = null;
}

function kv(title, value) {
  const row = document.createElement("div");
  row.className = "kv";
  const k = document.createElement("div");
  k.className = "title";
  k.textContent = title;
  const v = document.createElement("div");
  v.textContent = value;
  row.append(k, v);
  return row;
}

function renderNodeInfo(n) {
  nodeInfoEl.replaceChildren();
  nodeEditPanel.hidden = !n;
  if (!n) {
    nodeInfoEl.textContent = t("info.empty");
    return;
  }
  // 英語表示では英語ラベル（なければ元のラベル）だけを出す。日本語表示では両方
  nodeInfoEl.append(
    kv(t("info.id"), n.id),
    kv(t("info.label"), labelOf(n))
  );
  if (locale === "ja" && n.label_en) nodeInfoEl.append(kv(t("info.labelEn"), n.label_en));
  const vulnRow = kv(t("info.vuln"), String(n.vuln));
  nodeInfoEl.append(
    kv(t("info.type"), n.type || "-"),
    vulnRow,
    kv(t("info.importance"), String(n.importance))
  );

  const actions = document.createElement("div");
  actions.className = "node-info-actions";
  const toStart = document.createElement("button");
  toStart.type = "button";
  toStart.className = "small-btn";
  toStart.textContent = t("info.setStart");
  toStart.addEventListener("click", () => { startSelect.value = n.id; });
  const toGoal = document.createElement("button");
  toGoal.type = "button";
  toGoal.className = "small-btn";
  toGoal.textContent = t("info.setGoal");
  toGoal.addEventListener("click", () => { goalSelect.value = n.id; });
  actions.append(toStart, toGoal);
  nodeInfoEl.append(actions, whatifBlock(n, vulnRow.lastChild));

  // 出ていくエッジ・入ってくるエッジ（キーボードでもエッジを編集・削除できるように）
  const { outgoing, incoming } = core.edgesOf(data, n.id);
  nodeInfoEl.append(
    edgeList(t("info.outgoing", { n: outgoing.length }), outgoing, e => `→ ${labelOf(nodeById(e.target))} (${e.target})`),
    edgeList(t("info.incoming", { n: incoming.length }), incoming, e => `← ${labelOf(nodeById(e.source))} (${e.source})`)
  );
}

/**
 * もしもの欄：vuln をスライダーで動かすと、直前の探索の条件で計算し直し、1位の成功確率の「元→いま」を示す。
 * マップの値そのものを変える（エクスポートにも入る）ので、元の値に戻すボタンを付ける。
 */
function whatifBlock(n, vulnValueEl) {
  const box = document.createElement("div");
  box.className = "whatif";
  const label = document.createElement("label");
  label.htmlFor = "whatifRange";
  label.textContent = t("whatif.label");
  const row = document.createElement("div");
  row.className = "whatif-row";
  const range = document.createElement("input");
  range.type = "range";
  range.id = "whatifRange";
  range.min = "0";
  range.max = "1";
  range.step = "0.05";
  range.value = String(n.vuln);
  const out = document.createElement("output");
  out.id = "whatifValue";
  out.htmlFor = "whatifRange";
  out.textContent = n.vuln.toFixed(2);
  row.append(range, out);
  const reset = document.createElement("button");
  reset.type = "button";
  reset.id = "whatifReset";
  reset.className = "small-btn";
  const result = document.createElement("p");
  result.id = "whatifResult";
  result.className = "whatif-result";
  result.setAttribute("aria-live", "polite");

  const refresh = () => {
    const orig = whatifOriginals.get(n.id);
    reset.hidden = !orig;
    if (orig) reset.textContent = t("whatif.reset", { v: orig.vuln });
    const now = bestProbNow();
    if (now === null) {
      result.textContent = t("whatif.hint");
      return;
    }
    if (!orig || orig.baseline === null) {
      result.textContent = t("whatif.current", { after: core.formatPercent(now) });
      return;
    }
    result.textContent = t("whatif.result", { before: core.formatPercent(orig.baseline), after: core.formatPercent(now) });
  };
  const apply = value => {
    if (!whatifOriginals.has(n.id)) whatifOriginals.set(n.id, { vuln: n.vuln, baseline: bestProbNow() });
    n.vuln = core.toUnit(value, n.vuln);
    if (n.vuln === whatifOriginals.get(n.id).vuln) whatifOriginals.delete(n.id);
    range.value = String(n.vuln);
    out.textContent = n.vuln.toFixed(2);
    vulnValueEl.textContent = String(n.vuln);
    hidePopup();
    rerunSearch();
    refresh();
  };
  range.addEventListener("input", () => apply(range.value));
  reset.addEventListener("click", () => {
    const orig = whatifOriginals.get(n.id);
    if (orig) apply(orig.vuln);
  });
  refresh();
  box.append(label, row, reset, result);
  return box;
}

function edgeList(heading, edges, describe) {
  const box = document.createElement("div");
  box.className = "edge-group";
  const h = document.createElement("div");
  h.className = "edge-group-title";
  h.textContent = heading;
  box.append(h);
  if (!edges.length) return box;
  const ul = document.createElement("ul");
  ul.className = "edge-list";
  for (const e of edges) {
    const li = document.createElement("li");
    const text = document.createElement("span");
    text.className = "edge-text";
    text.textContent = `${describe(e)} weight ${e.weight}`;
    const names = { from: labelOf(nodeById(e.source)), to: labelOf(nodeById(e.target)) };
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "small-btn";
    edit.textContent = t("info.editEdge");
    edit.setAttribute("aria-label", t("edge.editAria", names));
    edit.addEventListener("click", () => openEdgeEdit(e.source, e.target));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "small-btn danger";
    del.textContent = t("info.deleteEdge");
    del.setAttribute("aria-label", t("edge.deleteAria", names));
    del.addEventListener("click", () => deleteEdge(e.source, e.target));
    li.append(text, edit, del);
    ul.append(li);
  }
  box.append(ul);
  return box;
}

function popupRow(label, value) {
  const row = document.createElement("div");
  row.className = "popup-row";
  const l = document.createElement("span");
  l.className = "popup-label";
  l.textContent = `${label}:`;
  const v = document.createElement("span");
  v.textContent = value;
  row.append(l, " ", v);
  return row;
}

function showNodeInfo(n){
  selectedNode = n;

  // サイドバーにも表示
  renderNodeInfo(n);

  // ポップアップを表示（中身は textContent で組み立てる）
  const header = document.createElement("div");
  header.className = "popup-header";
  header.textContent = labelOf(n);
  nodePopup.replaceChildren(
    header,
    popupRow(t("info.id"), n.id),
    popupRow(t("info.type"), n.type || "-"),
    popupRow(t("info.vuln"), String(n.vuln)),
    popupRow(t("info.importance"), String(n.importance))
  );
  nodePopup.hidden = false;

  // ノードの右側に置き、キャンバスの外へはみ出さないように寄せる（ズームの縮尺と位置を反映する）
  const tr = d3.zoomTransform(svg.node());
  const [cx, cy] = tr.apply([n.x, n.y]);
  const r = nodeRadius(n) * tr.k;
  const wrapW = canvasWrap.clientWidth;
  const wrapH = canvasWrap.clientHeight;
  const pw = nodePopup.offsetWidth;
  const ph = nodePopup.offsetHeight;
  let x = cx + r + 10;
  if (x + pw > wrapW - 8) x = cx - r - 10 - pw;
  x = core.clamp(x, 8, Math.max(8, wrapW - pw - 8));
  const y = core.clamp(cy - 30, 8, Math.max(8, wrapH - ph - 8));
  nodePopup.style.left = `${x}px`;
  nodePopup.style.top = `${y}px`;
}

function hidePopup() {
  nodePopup.hidden = true;
}

// ポップアップを閉じる処理
svg.on("click", function(event) {
  if (event.target === svg.node()) hidePopup();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !nodePopup.hidden) hidePopup();
});

/* ---------- 探索 ---------- */

function updateModeFields() {
  // ノード難易度の重みはコスト順でだけ使う
  nodePenaltyInput.disabled = rankModeSelect.value !== "cost";
}

analyzeBtn.addEventListener("click", ()=>{
  if (!data) return;
  const sId = startSelect.value;
  const gId = goalSelect.value;
  if (!sId || !gId || sId === gId) {
    showStatus(() => t("err.selectEndpoints"), "error");
    return;
  }
  showStatus();
  const nodePenalty = core.sanitizePenalty(nodePenaltyInput.value);
  const k = core.sanitizeK(kPathsInput.value);
  nodePenaltyInput.value = String(nodePenalty);
  kPathsInput.value = String(k);

  currentMode = rankModeSelect.value === "cost" ? "cost" : "prob";
  lastSearch = { sId, gId, mode: currentMode, k, nodePenalty };
  rerunSearch();
  if (selectedNode) renderNodeInfo(selectedNode); // もしもの欄の「元→いま」を新しい探索に合わせる
  revealResults();
});

/** 直前の探索の条件で、経路・目標ごとのリスク・対策の効果を計算し直して描く */
function rerunSearch() {
  if (!lastSearch) return;
  const { sId, gId, mode, k, nodePenalty } = lastSearch;
  if (!nodeById(sId) || !nodeById(gId)) return;
  stopAnimation();
  currentMode = mode;
  currentPaths = core.findPaths(data, sId, gId, { mode, k, nodePenalty });
  resultsShown = true;
  selectedPathIndex = 0;
  renderKPathsResult();

  // 同じ開始ノードから、各ノードを目標にしたときのリスク（並べ方によらず成功確率で求める）
  riskStartId = sId;
  riskRows = core.targetRisks(data, sId);
  renderTargetRisks();

  // 対策の効果（1位の経路のノードを1つ塞ぐ、すべての経路を断つ最小の組）
  impact = { cut: core.minVertexCut(data, sId, gId), block: core.blockImpact(data, sId, gId) };
  renderImpact();
}

/** 直前の探索の開始と目標での、成功確率の最大値（探索していなければ null） */
function bestProbNow() {
  if (!lastSearch) return null;
  const [top] = core.findPaths(data, lastSearch.sId, lastSearch.gId, { mode: "prob", k: 1 });
  return top ? top.successProb : 0;
}

/** 対策の効果の欄と、最小の組の印（赤い輪） */
function renderImpact() {
  impactList.replaceChildren();
  const show = impact !== null && impact.block.before > 0;
  impactEl.hidden = !show;
  markCutNodes();
  if (!show) return;
  const { cut, block } = impact;
  impactCut.textContent = cut.direct
    ? t("impact.cutDirect")
    : t("impact.cut", { size: cut.size, list: cut.nodes.map(i => labelOf(data.nodes[i])).join(t("list.sep")) });
  impactListTitle.textContent = t("impact.listTitle");
  for (const row of block.rows) {
    const li = document.createElement("li");
    const label = labelOf(nodeById(row.id));
    const before = core.formatPercent(row.before);
    li.textContent = row.after > 0
      ? t("impact.row", { label, before, after: core.formatPercent(row.after), change: `−${(row.drop / row.before * 100).toFixed(1)}%` })
      : t("impact.rowCut", { label, before });
    impactList.append(li);
  }
}

function markCutNodes() {
  if (!nodeSel) return;
  const ids = new Set(impact && !impact.cut.direct ? impact.cut.nodes.map(i => data.nodes[i].id) : []);
  nodeSel.classed("node-cut", n => ids.has(n.id));
}

/** 目標ごとのリスクの一覧（上位10件）。行ごとに「成功確率×重要度＝リスク」を示す */
function renderTargetRisks() {
  targetRiskEl.hidden = riskStartId === null;
  targetRiskList.replaceChildren();
  if (riskStartId === null) return;
  const start = nodeById(riskStartId);
  if (!riskRows.length) {
    targetRiskNote.textContent = t("risk.none");
    return;
  }
  const shown = riskRows.slice(0, RISK_ROWS_SHOWN);
  targetRiskNote.textContent = t("risk.note", { start: labelOf(start), count: riskRows.length, shown: shown.length });
  // いまの目標が上位に入らないときは、本当の順位をつけて末尾に足す（目標が一覧から消えないように）
  const goalRank = riskRows.findIndex(r => r.id === goalSelect.value);
  const items = shown.map((row, i) => [row, i]);
  if (goalRank >= shown.length) items.push([riskRows[goalRank], goalRank]);
  items.forEach(([row, i]) => {
    const node = nodeById(row.id);
    const li = document.createElement("li");
    li.className = "target-risk-item" + (row.id === goalSelect.value ? " is-current" : "") + (i >= shown.length ? " is-extra" : "");
    const head = document.createElement("div");
    head.className = "target-risk-head";
    const name = document.createElement("span");
    name.className = "target-risk-name";
    name.textContent = `#${i + 1} ${labelOf(node)}` + (row.id === goalSelect.value ? t("risk.current") : "");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "small-btn";
    btn.textContent = t("risk.search");
    btn.setAttribute("aria-label", t("risk.searchAria", { label: labelOf(node) }));
    btn.addEventListener("click", () => {
      goalSelect.value = row.id;
      analyzeBtn.click();
    });
    head.append(name, btn);
    const formula = document.createElement("div");
    formula.className = "target-risk-formula";
    formula.textContent = t("risk.formula", {
      p: core.formatPercent(row.successProb), imp: String(row.importance), r: core.formatScore(row.risk), hops: row.hops
    });
    li.append(head, formula);
    targetRiskList.append(li);
  });
}

/** 広い画面（サイドバーだけがスクロールする）では、結果が隠れていればサイドバーを送る */
function revealResults() {
  const sidebar = document.querySelector(".sidebar");
  const results = document.getElementById("results");
  if (getComputedStyle(sidebar).overflowY !== "auto") return; // 狭い画面ではページを動かさない
  const top = results.offsetTop;
  if (top + 120 > sidebar.scrollTop + sidebar.clientHeight) {
    sidebar.scrollTo({ top: Math.max(0, top - 8) });
  }
}

rankModeSelect.addEventListener("change", updateModeFields);

// 経路以外を薄くする（切り替えたら、選んでいる経路で描き直す）
dimOthersInput.addEventListener("change", () => {
  if (!currentPaths.length) return;
  stopAnimation();
  highlightPath(currentPaths[selectedPathIndex].path);
  markCommonNodes();
});

exportBtn.addEventListener("click", ()=>{
  if (!data) return;
  const json = JSON.stringify(core.serializeGraph(data), null, 2) + "\n";
  const blob = new Blob([json], {type: "application/json"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = core.exportFileName(data.meta);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// 起動時の読込、サンプル、ファイルを通して最後に選んだ内容だけを反映する。
let loadRevision = 0;
function beginLoad() {
  // 初期表示より早く別の読込を始めた場合も、読込失敗で空画面にしない。
  if (!data) setGraph(fallbackGraph());
  clearTimeout(notificationTimer);
  presetNotification.hidden = true;
  lastNotification = null;
  showStatus();
  return ++loadRevision;
}

fileInput.addEventListener("change", async (e)=>{
  const f = e.target.files?.[0];
  if (!f) return;
  fileInput.value = "";
  const revision = beginLoad();

  try{
    // ファイルサイズ制限（5MB）
    if (f.size > core.LIMITS.maxFileBytes) {
      throw new core.GraphError("fileTooLarge", { mb: core.LIMITS.maxFileBytes / 1024 / 1024 });
    }
    const text = await f.text();
    if (revision !== loadRevision) return;
    const { graph, warnings } = core.parseGraphText(text);
    setGraph(graph);
    const codes = [...new Set(warnings.map(w => w.code))];
    if (warnings.length) {
      showStatus(() => t("warn.summary", {
        title: metaTitle(graph.meta, f.name),
        count: warnings.length,
        list: codes.map(code => t(`warn.${code}`)).join(t("list.sep"))
      }));
    } else {
      showStatus();
    }
    showPresetNotification(graph, f.name);
  }catch(err){
    if (revision !== loadRevision) return;
    showStatus(() => t("err.importFailed", { reason: graphErrorText(err) }), "error");
  }
});

/* ---------- Render K paths results ---------- */

function emptyState() {
  const box = document.createElement("div");
  box.className = "empty-state";
  const icon = document.createElement("div");
  icon.className = "empty-icon";
  icon.textContent = "🔍";
  icon.setAttribute("aria-hidden", "true");
  const text = document.createElement("div");
  text.className = "empty-text";
  text.textContent = t("results.emptyTitle");
  const hint = document.createElement("div");
  hint.className = "empty-hint";
  hint.textContent = t("results.emptyHint");
  box.append(icon, text, hint);
  return box;
}

/** 結果を消す（マップが変わったときは必ず呼ぶ。古い経路の添字は新しいマップと合わない） */
function resetResults() {
  stopAnimation();
  currentPaths = [];
  resultsShown = false;
  selectedPathIndex = 0;
  pathsListEl.replaceChildren(emptyState());
  resultsSummaryEl.textContent = "";
  commonNodesEl.textContent = "";
  riskStartId = null;
  riskRows = [];
  renderTargetRisks();
  impact = null;
  renderImpact();
  lastSearch = null;
  clearHighlight();
  markCommonNodes();
}

function metric(label, value, cls) {
  const m = document.createElement("span");
  m.className = "metric";
  const l = document.createElement("span");
  l.className = "metric-label";
  l.textContent = label;
  const v = document.createElement("span");
  v.className = `metric-value ${cls}`;
  v.textContent = value;
  m.append(l, v);
  return m;
}

function renderKPathsResult(){
  const nodes = data.nodes;
  clearHighlight();

  if (!currentPaths.length){
    const none = document.createElement("div");
    none.className = "no-path";
    none.textContent = currentMode === "prob" ? t("results.noneProb") : t("results.none");
    pathsListEl.replaceChildren(none);
    resultsSummaryEl.textContent = none.textContent;
    commonNodesEl.textContent = "";
    markCommonNodes();
    return;
  }

  // 複数経路を表示
  pathsListEl.replaceChildren();
  currentPaths.forEach((p, index) => {
    const item = document.createElement("div");
    item.className = "path-item" + (index === selectedPathIndex ? " selected" : "");
    item.dataset.rank = String(index); // ランクに応じた色分け用

    const select = document.createElement("button");
    select.type = "button";
    select.className = "path-select";
    select.setAttribute("aria-pressed", String(index === selectedPathIndex));

    const header = document.createElement("span");
    header.className = "path-header";
    const rank = document.createElement("span");
    rank.className = "path-rank";
    rank.textContent = `#${index + 1}`;
    const hops = document.createElement("span");
    hops.className = "path-hops";
    hops.textContent = t("results.hops", { n: p.hops });
    header.append(rank, hops);

    const metrics = document.createElement("span");
    metrics.className = "path-metrics";
    metrics.append(
      metric(t("results.prob"), core.formatPercent(p.successProb), "success-prob"),
      metric(t("results.risk"), core.formatScore(p.risk), "risk-index"),
      metric(t("results.cost"), core.formatCost(p.cost), "cost-value")
    );

    const route = document.createElement("span");
    route.className = "path-route";
    route.textContent = p.path.map(i => labelOf(nodes[i])).join(" → ");
    route.title = p.path.map(i => nodes[i].id).join(" → ");

    select.append(header, metrics, route);
    select.addEventListener("click", () => {
      stopAnimation();
      selectedPathIndex = index;
      renderKPathsResult();
    });

    // アニメーション再生ボタン
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "play-btn";
    playBtn.textContent = "▶";
    playBtn.setAttribute("aria-label", t("results.play", { n: index + 1 }));
    playBtn.title = t("results.play", { n: index + 1 });
    playBtn.addEventListener("click", () => animatePath(index));

    item.append(select, playBtn);
    pathsListEl.appendChild(item);
  });

  resultsSummaryEl.textContent = t("results.summary", { count: currentPaths.length, mode: t(`mode.${currentMode}`) });

  // 表示中の経路がすべて通るノード（対策を置く候補）
  if (currentPaths.length >= 2) {
    const common = core.commonNodes(currentPaths).map(i => labelOf(data.nodes[i]));
    commonNodesEl.textContent = common.length
      ? t("results.common", { count: currentPaths.length, list: common.join(t("list.sep")) })
      : t("results.commonNone", { count: currentPaths.length });
  } else {
    commonNodesEl.textContent = "";
  }
  markCommonNodes();

  // 選択された経路をハイライト
  if (selectedPathIndex < currentPaths.length){
    highlightPath(currentPaths[selectedPathIndex].path);
  }
}

/** 経路（ノードの添字の列）を ID の組の集合にする */
function pathEdgeKeys(path) {
  const keys = new Set();
  for (let i = 0; i < path.length - 1; i++) {
    keys.add(`${data.nodes[path[i]].id}>${data.nodes[path[i + 1]].id}`);
  }
  return keys;
}

function linkKey(e) {
  return `${core.endpointId(e.source)}>${core.endpointId(e.target)}`;
}

function clearHighlight() {
  if (!linkSel || !nodeSel) return;
  linkSel.classed("highlight", false).classed("pulse", false).classed("animate-edge", false)
    .classed("animate-current-edge", false).classed("animate-future-edge", false).classed("animate-dim", false)
    .classed("path-dim", false);
  nodeSel.classed("node-highlight", false).classed("animate-node", false).classed("animate-current", false)
    .classed("animate-future", false).classed("animate-dim", false).classed("path-dim", false);
}

/** 表示中の経路がすべて通るノードに印を付ける（経路が2本未満なら外す） */
function markCommonNodes() {
  if (!nodeSel) return;
  const ids = new Set(currentPaths.length >= 2 ? core.commonNodes(currentPaths).map(i => data.nodes[i].id) : []);
  nodeSel.classed("node-common", n => ids.has(n.id));
}

function highlightPath(path){
  clearHighlight();
  if (!path || path.length < 2) return;

  // パスのエッジを強調
  const keys = pathEdgeKeys(path);
  linkSel.each(function(e){
    const hit = keys.has(linkKey(e));
    d3.select(this).classed("highlight", hit).classed("pulse", hit);
  });

  // ノードもハイライト
  const nodeSet = new Set(path.map(i => data.nodes[i].id));
  nodeSel.each(function(n){
    d3.select(this).classed("node-highlight", nodeSet.has(n.id));
  });

  // 経路以外を薄くする（大きなマップで経路が埋もれないように。切り替えられる）
  if (dimOthersInput.checked) {
    linkSel.classed("path-dim", e => !keys.has(linkKey(e)));
    nodeSel.classed("path-dim", n => !nodeSet.has(n.id));
  }
}

// アニメーション再生
let currentAnimation = null;

function stopAnimation() {
  if (currentAnimation){
    clearTimeout(currentAnimation);
    currentAnimation = null;
  }
}

function animatePath(pathIndex){
  // 経路を選択状態にする（既存のアニメーションもここで止まる）
  stopAnimation();
  selectedPathIndex = pathIndex;
  renderKPathsResult();
  clearHighlight();

  const path = currentPaths[pathIndex]?.path;
  if (!path || path.length < 2) return;
  const ids = path.map(i => data.nodes[i].id);
  const inPath = new Set(ids);
  const allKeys = pathEdgeKeys(path);
  let step = 0;

  function animateStep(){
    if (step >= ids.length){
      // アニメーション完了 - 全経路を最終状態で表示
      nodeSel.each(function(n){
        d3.select(this)
          .classed("animate-current", false)
          .classed("animate-future", false)
          .classed("animate-node", inPath.has(n.id))
          .classed("animate-dim", !inPath.has(n.id)); // 経路外を暗くする
      });
      linkSel.each(function(e){
        const hit = allKeys.has(linkKey(e));
        d3.select(this)
          .classed("animate-edge", hit)
          .classed("animate-current-edge", false)
          .classed("animate-future-edge", false)
          .classed("pulse", false)
          .classed("animate-dim", !hit); // 経路外を暗くする
      });
      currentAnimation = null;
      return;
    }

    const past = new Set(ids.slice(0, step));
    const current = ids[step];
    const pastKeys = new Set();
    for (let i = 1; i < step; i++) pastKeys.add(`${ids[i - 1]}>${ids[i]}`);
    const currentKey = step > 0 ? `${ids[step - 1]}>${current}` : null;

    // すべてのノードの状態を更新
    nodeSel.each(function(n){
      const isCurrent = n.id === current;
      const isPast = past.has(n.id);
      d3.select(this)
        .classed("animate-current", isCurrent)
        .classed("animate-node", isPast && !isCurrent)
        .classed("animate-future", inPath.has(n.id) && !isCurrent && !isPast)
        .classed("animate-dim", !inPath.has(n.id)); // 経路外のノードを暗く
    });

    // すべてのエッジの状態を更新
    linkSel.each(function(e){
      const key = linkKey(e);
      const isCurrentEdge = key === currentKey;
      const isPastEdge = pastKeys.has(key);
      const isFutureEdge = allKeys.has(key) && !isCurrentEdge && !isPastEdge;
      d3.select(this)
        .classed("animate-edge", isPastEdge)
        .classed("animate-current-edge", isCurrentEdge)
        .classed("animate-future-edge", isFutureEdge)
        .classed("pulse", isCurrentEdge)
        .classed("animate-dim", !allKeys.has(key)); // 経路外のエッジを暗く
    });

    step++;
    currentAnimation = setTimeout(animateStep, 1000); // 1000msごとに次のステップ
  }

  // アニメーション開始
  animateStep();
}

/* ---------- 編集機能 ---------- */

/** マップを書き換えたあとの共通処理。開始・目標の選択は残し、結果は消す */
function afterEdit() {
  loadRevision++;
  whatifOriginals.clear(); // 編集で値を確定したので、もしもの「元の値」は持たない
  buildUIOptions(data.nodes, { keepSelection: true });
  drawGraph(data, { fit: false });
  resetResults();
  renderNodeInfo(selectedNode);
}

function setTypeOptions(type) {
  // 選択肢にない種類（インポートしたファイルの独自の種類）は一時的に足して、保存で空にならないようにする
  nodeDialogType.querySelectorAll("option[data-extra]").forEach(o => o.remove());
  if (!core.NODE_TYPES.includes(type)) {
    const o = document.createElement("option");
    o.value = type;
    o.textContent = type;
    o.dataset.extra = "1";
    nodeDialogType.appendChild(o);
  }
  nodeDialogType.value = type;
}

function setColorAuto(auto) {
  nodeDialogColorAuto.checked = auto;
  if (auto) nodeDialogColor.value = core.typeColor(nodeDialogType.value);
}

function openDialog(dlg, errEl) {
  errEl.textContent = "";
  errEl.hidden = true;
  dlg.showModal();
}

function dialogError(errEl, text) {
  errEl.textContent = text;
  errEl.hidden = false;
}

// ノード追加ボタン
addNodeBtn.addEventListener('click', () => {
  if (!data) return;
  editMode = 'add';
  nodeDialogTitle.textContent = t("dialog.addTitle");
  nodeDialogId.value = core.nextNodeId(data.nodes);
  nodeDialogLabel.value = '';
  nodeDialogLabelEn.value = '';
  setTypeOptions('node');
  nodeDialogVuln.value = 0.5;
  nodeDialogImportance.value = 0.5;
  setColorAuto(true);
  nodeDialogId.disabled = false;
  openDialog(nodeDialog, nodeDialogError);
});

// ノード編集ボタン
editNodeBtn.addEventListener('click', () => {
  if (!selectedNode) return;
  editMode = 'edit';
  nodeDialogTitle.textContent = t("dialog.editTitle");
  nodeDialogId.value = selectedNode.id;
  nodeDialogLabel.value = selectedNode.label;
  nodeDialogLabelEn.value = selectedNode.label_en || '';
  setTypeOptions(selectedNode.type);
  nodeDialogVuln.value = selectedNode.vuln;
  nodeDialogImportance.value = selectedNode.importance;
  setColorAuto(!selectedNode.color);
  if (selectedNode.color) nodeDialogColor.value = selectedNode.color;
  nodeDialogId.disabled = true;
  openDialog(nodeDialog, nodeDialogError);
});

// ノード削除ボタン
deleteNodeBtn.addEventListener('click', () => {
  if (!selectedNode) return;
  if (!confirm(t("confirm.deleteNode", { label: labelOf(selectedNode) }))) return;

  const id = selectedNode.id;
  data.nodes = data.nodes.filter(n => n.id !== id);
  // 関連するエッジと攻撃目標からも外す
  data.edges = data.edges.filter(e => e.source !== id && e.target !== id);
  data.attack_goals = (data.attack_goals || []).filter(g => g !== id);

  selectedNode = null;
  renderNodeInfo(null);
  afterEdit();
});

// ノードダイアログ保存
nodeDialogSave.addEventListener('click', () => {
  const id = nodeDialogId.value.trim();
  const label = nodeDialogLabel.value.trim() || id;
  const labelEn = nodeDialogLabelEn.value.trim();
  const type = nodeDialogType.value || 'node';
  const vuln = core.toUnit(nodeDialogVuln.value, 0.5);
  const importance = core.toUnit(nodeDialogImportance.value, 0.5);
  const auto = nodeDialogColorAuto.checked;
  const color = nodeDialogColor.value;

  // 入力バリデーション（インポートと同じ規則）
  if (editMode === 'add' && !core.ID_PATTERN.test(id)) {
    dialogError(nodeDialogError, t("err.idPattern"));
    return;
  }
  if (label.length > core.LIMITS.maxLabelLength || labelEn.length > core.LIMITS.maxLabelLength) {
    dialogError(nodeDialogError, t("err.labelTooLong"));
    return;
  }

  if (editMode === 'add') {
    // ID重複チェック
    if (data.nodes.some(n => n.id === id)) {
      dialogError(nodeDialogError, t("err.idExists"));
      return;
    }
    const newNode = {id, label, type, vuln, importance};
    if (labelEn) newNode.label_en = labelEn;
    if (!auto && core.COLOR_PATTERN.test(color)) newNode.color = color.toLowerCase();
    data.nodes.push(newNode);
  } else if (editMode === 'edit' && selectedNode) {
    // 既存ノードを更新
    const node = data.nodes.find(n => n.id === selectedNode.id);
    if (node) {
      node.label = label;
      if (labelEn) node.label_en = labelEn;
      else delete node.label_en;
      node.type = type;
      node.vuln = vuln;
      node.importance = importance;
      if (!auto && core.COLOR_PATTERN.test(color)) {
        node.color = color.toLowerCase();
      } else {
        delete node.color; // 種類に応じた自動の色に戻す
      }
      selectedNode = node;
    }
  }

  nodeDialog.close();
  renderNodeInfo(selectedNode);
  afterEdit();
});

// ノードダイアログキャンセル
nodeDialogCancel.addEventListener('click', () => nodeDialog.close());

// 色: 自動にする／色を選んだら自動を外す
nodeDialogColorReset.addEventListener('click', () => setColorAuto(true));
nodeDialogColorAuto.addEventListener('change', () => setColorAuto(nodeDialogColorAuto.checked));
nodeDialogColor.addEventListener('input', () => { nodeDialogColorAuto.checked = false; });
nodeDialogType.addEventListener('change', () => {
  if (nodeDialogColorAuto.checked) nodeDialogColor.value = core.typeColor(nodeDialogType.value);
});

/** エッジのダイアログの見出しとボタンを、追加・編集の別に合わせる */
function setEdgeDialogMode() {
  const editing = edgeEditKey !== null;
  edgeDialogTitle.textContent = t(editing ? "dialog.edgeEditTitle" : "dialog.edgeTitle");
  edgeDialogSave.textContent = t(editing ? "dialog.save" : "dialog.add");
  edgeDialogSource.disabled = editing;
  edgeDialogTarget.disabled = editing;
  edgeDialogBothRow.hidden = editing;
}

// エッジ追加ボタン
addEdgeBtn.addEventListener('click', () => {
  if (!data || data.nodes.length < 2) {
    showStatus(() => t("err.needTwoNodes"), "error");
    return;
  }
  edgeEditKey = null;
  edgeDialogSource.value = startSelect.value || data.nodes[0].id;
  edgeDialogTarget.value = data.nodes.find(n => n.id !== edgeDialogSource.value).id;
  edgeDialogWeight.value = 1.0;
  edgeDialogBoth.checked = false;
  setEdgeDialogMode();
  openDialog(edgeDialog, edgeDialogError);
});

/** 既存のエッジを編集する（weight だけを変える。向きや端点を変えるときは削除して追加する） */
function openEdgeEdit(source, target) {
  const e = data.edges.find(x => x.source === source && x.target === target);
  if (!e) return;
  edgeEditKey = { source, target };
  edgeDialogSource.value = source;
  edgeDialogTarget.value = target;
  edgeDialogWeight.value = e.weight;
  setEdgeDialogMode();
  openDialog(edgeDialog, edgeDialogError);
}

function deleteEdge(source, target) {
  const names = { from: labelOf(nodeById(source)), to: labelOf(nodeById(target)) };
  if (!confirm(t("confirm.deleteEdge", names))) return;
  data.edges = core.removeEdge(data, source, target);
  afterEdit();
  if (selectedNode) nodeInfoEl.focus(); // 押したボタンが消えるので、フォーカスをノード情報へ戻す
}

// エッジダイアログ保存（計算部の addEdge・updateEdgeWeight と同じ規則で検証する）
edgeDialogSave.addEventListener('click', () => {
  if (edgeEditKey) {
    const r = core.updateEdgeWeight(data, edgeEditKey.source, edgeEditKey.target, edgeDialogWeight.value);
    if (r.error) {
      dialogError(edgeDialogError, t(r.error === "weight" ? "err.weight" : "err.noEdge"));
      return;
    }
    data.edges = r.edges;
  } else {
    const r = core.addEdge(data, edgeDialogSource.value, edgeDialogTarget.value, edgeDialogWeight.value,
      { bidirectional: edgeDialogBoth.checked });
    if (r.error) {
      const key = r.error === "tooManyEdges" ? "graph.tooManyEdges" : `err.${r.error}`;
      dialogError(edgeDialogError, t(key, { max: core.LIMITS.maxEdges }));
      return;
    }
    data.edges = r.edges;
    if (r.reverseSkipped) showStatus(() => t("status.reverseSkipped"));
  }

  edgeDialog.close();
  afterEdit();
});

// エッジダイアログキャンセル
edgeDialogCancel.addEventListener('click', () => edgeDialog.close());

// ダイアログ外（背景）クリックで閉じる
for (const dlg of [nodeDialog, edgeDialog]) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
}

// プリセット読込ボタン
loadPresetBtn.addEventListener('click', async () => {
  const preset = presetSelect.value;
  const revision = beginLoad();
  if (!preset) {
    showStatus(() => t("err.selectPreset"), "error");
    return;
  }

  try {
    const graph = await loadSample(preset);
    if (revision !== loadRevision) return;
    setGraph(graph);
    showStatus();
    // 通知を表示
    showPresetNotification(graph, preset);
  } catch {
    if (revision !== loadRevision) return;
    showStatus(() => t("err.presetLoad"), "error");
  }
});

// 読み込みの通知を表示（fallback はタイトルがないときの名前）
function showPresetNotification(graph, fallback) {
  lastNotification = { meta: graph.meta, fallback, nodes: graph.nodes.length, edges: graph.edges.length };
  renderNotification();

  presetNotification.classList.remove('hiding');
  presetNotification.hidden = false;

  // 3秒後に自動で閉じる
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(hidePresetNotification, 3000);
}

function renderNotification() {
  const n = lastNotification;
  presetNotificationTitle.textContent = t("notify.loaded");
  const strong = document.createElement("strong");
  strong.textContent = metaTitle(n.meta, n.fallback);
  presetNotificationDetail.replaceChildren(strong, document.createElement("br"),
    t("notify.detail", { nodes: n.nodes, edges: n.edges }));
}

// 通知を閉じる
function hidePresetNotification() {
  clearTimeout(notificationTimer);
  presetNotification.classList.add('hiding');
  notificationTimer = setTimeout(() => {
    presetNotification.hidden = true;
    presetNotification.classList.remove('hiding');
  }, 300);
}

// 通知の閉じるボタン
presetNotificationClose.addEventListener('click', hidePresetNotification);

/* ---------- 起動 ---------- */

fitBtn.addEventListener('click', fitView);

// 言語の切り替え（?lang= → 保存した選択 → ブラウザーの言語）
langToggle.addEventListener('click', () => {
  const next = locale === "ja" ? "en" : "ja";
  saveLocale(next);
  setLocale(next);
});

locale = core.resolveLocale({ query: location.search, saved: readSavedLocale(), languages: navigator.languages || [] });
applyStaticText();
updateModeFields();
const initialRevision = loadRevision;
loadSample("sample-facility")
  .then(graph => { if (loadRevision === initialRevision) setGraph(graph); })
  .catch(() => {
    if (loadRevision !== initialRevision) return;
    // サンプルを読めないとき（オフラインなど）は最小のマップで動かす
    setGraph(fallbackGraph());
  });
