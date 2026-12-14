/* 今日盈亏 —— 取数 + 计算 + 渲染。持仓在本机 localStorage("holdings"),在 App 里编辑,不随代码发布。
 *
 * 从安卓版 (app.stock.pnl 1.0) 移植:
 *  - 去掉了安卓原生网络桥 (AndroidNet / window.__net):腾讯 qt.gtimg.cn 返回
 *    Access-Control-Allow-Origin: *,浏览器里直接 fetch 即可,GBK 用 TextDecoder 解。
 *  - 安卓的 onResume 刷新 (window.__resume) 换成页面重新可见时刷新。
 *  - 计算逻辑、护栏、显示规则与安卓版逐行一致。
 *  - 持仓不再写在代码里:编辑页按行输入,存本机;市场按代码推断,名称可省(用腾讯返回的名称)。
 */
"use strict";

const CFG = window.CFG;

/* ---------------- 取数:腾讯 qt.gtimg.cn,持仓 + 港币汇率合并成 1 个请求 ---------------- */

// 与 stock-sentinel src/fetch.py 同一道护栏:腾讯按下标解析,改字段顺序会静默给出错价,
// 错价会直接算进今日盈亏 —— 宁可让这只进 errors 也不放宽。
const TX_MAX_MOVE = 0.30;
const TX = { name: 1, code: 2, last: 3, prev: 4, time: 30 };   // 与 src/portfolio.py 的 TX 一致
const FX_SYM = "whHKDCNY";                                      // [2]=HKDCNY [3]=汇率 [5]=时间

async function httpGet(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return new TextDecoder("gbk").decode(await r.arrayBuffer());
}

function parseTx(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/v_([A-Za-z0-9]+)="([^"]*)"/);
    if (m && m[2].includes("~")) out[m[1]] = m[2].split("~");
  }
  return out;
}

/** A股 20260923150003 / 港股 2026/09/23 16:08:10 → 2026-09-23 15:00:03 */
function qtTime(raw) {
  raw = (raw || "").trim();
  if (/^\d{14}$/.test(raw))
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}`;
  return raw.replace(/\//g, "-").slice(0, 19) || null;
}

/** localStorage 读写;一个参数是读,两个参数是写。存不了(隐私模式等)就当没有。 */
function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || "null");
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) { return null; }
}

/* ---------------- 持仓:本机存储 + 文本格式(编辑页 / 备份都用它) ---------------- */

/** 按代码推断市场:5 位港股;6 位里 5/6/9 开头沪市,0/1/2/3 开头深市。推断不了返回 null。 */
function inferMarket(code) {
  if (code.length === 5) return "hk";
  if (/^[569]/.test(code)) return "sh";
  if (/^[0123]/.test(code)) return "sz";
  return null;
}

/** 解析编辑框文本。每行「代码 股数 名称」;代码可带 sh/sz/hk 前缀(如 sz159915 或 hk 00005)。# 开头是注释。
 *  「现金 金额 备注」是人民币现金,可写多行(比如每个账户一行),合计只加进市值,不影响今日盈亏和涨跌幅。 */
function parseHoldings(text) {
  const list = [], cash = [], errors = [], seen = new Set();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\u3000/g, " ").trim();
    if (!line || line.startsWith("#")) return;
    const bad = msg => errors.push(`第 ${i + 1} 行「${line}」:${msg}`);
    const c = line.match(/^(?:现金|cash)\s*[:：]?\s*(\S*)\s*(.*)$/i);
    if (c) {
      const amount = Number(c[1].replace(/,/g, ""));
      if (!c[1] || !Number.isFinite(amount)) return bad("现金金额要写数字,如:现金 12345.67");
      cash.push({ amount, name: c[2] });
      return;
    }
    let t = line.split(/\s+/);
    if (/^(sh|sz|hk)$/i.test(t[0]) && t.length > 1) t = [t[0] + t[1], ...t.slice(2)];
    const m = (t[0] || "").match(/^(sh|sz|hk)?(\d{5,6})$/i);
    if (!m) return bad("代码应为 6 位 A 股或 5 位港股");
    const code = m[2], market = m[1] ? m[1].toLowerCase() : inferMarket(code);
    if (!market) return bad("看不出是沪市还是深市,请在代码前加 sh 或 sz");
    if ((market === "hk") !== (code.length === 5)) return bad("港股 5 位,A 股 6 位");
    const shares = Number((t[1] || "").replace(/,/g, ""));
    if (!Number.isInteger(shares) || shares <= 0) return bad("股数要写正整数");
    if (seen.has(market + code)) return bad("重复了");
    seen.add(market + code);
    list.push({ code, market, shares, name: t.slice(2).join(" ") });
  });
  return { list, cash, errors };
}

/** 现金合计(人民币)。 */
function cashTotal() {
  return (store("cash") || []).reduce((s, c) => s + c.amount, 0);
}

/** 持仓 + 现金 → 编辑框文本;能推断出的市场就不写前缀。现金行放最后。 */
function formatHoldings(list, cash) {
  return (list || []).map(h =>
    [(inferMarket(h.code) === h.market ? "" : h.market) + h.code, h.shares, h.name].filter(x => x !== "").join(" ")
  ).concat((cash || []).map(c => ["现金", c.amount, c.name].filter(x => x !== "").join(" "))
  ).join("\n");
}

/** 返回今日盈亏汇总;全部失败时抛错。 */
async function computeToday() {
  const hs = store("holdings") || [];
  const syms = hs.map(h => h.market + h.code);
  const q = parseTx(await httpGet("https://qt.gtimg.cn/q=" + syms.concat(FX_SYM).join(",")));

  // 汇率:取到且过了校验就存起来;取不到用最近一次成功值并标 fx_stale
  let fx = null, fxStale = false;
  const needFx = hs.some(h => h.market === "hk");
  if (needFx) {
    const f = q[FX_SYM], r = f ? parseFloat(f[3]) : NaN;
    if (f && f[2] === "HKDCNY" && r > 0.5 && r < 1.5) {
      fx = r;
      store("fx", { rate: r, at: qtTime(f[5]) });
    } else {
      const saved = store("fx");
      if (saved) { fx = saved.rate; fxStale = true; }
    }
  }

  let pnl = 0, prevVal = 0, val = 0;
  const rows = [], errors = [], times = {};
  hs.forEach((h, i) => {
    const f = q[syms[i]];
    const name = h.name || (f && f[TX.name]) || h.code;
    const err = reason => errors.push({ code: h.code, name, reason });
    if (!f) return err("腾讯未返回 " + syms[i]);
    if (f[TX.code] !== h.code) return err(`报价代码 ${f[TX.code]} 与持仓 ${h.code} 不符`);
    const prev = parseFloat(f[TX.prev]), last = parseFloat(f[TX.last]);
    if (!(prev > 0)) return err("没有昨收");
    const suspended = !(last > 0);                 // 停牌:现价取昨收,今日盈亏 0
    const price = suspended ? prev : last;
    if (Math.abs(price / prev - 1) > TX_MAX_MOVE)
      return err(`现价 ${price} 偏离昨收 ${prev} 超 30%,判为不可信`);
    const rate = h.market === "hk" ? fx : 1;
    if (rate == null) return err("拿不到港币汇率,港股无法折算");
    const pi = h.shares * (price - prev) * rate;   // 先逐只折算成人民币再求和
    pnl += pi;
    prevVal += h.shares * prev * rate;
    val += h.shares * price * rate;
    const mk = h.market === "hk" ? "hk" : "cn", t = qtTime(f[TX.time]);
    if (t && (!times[mk] || t > times[mk])) times[mk] = t;
    rows.push({ code: h.code, name, market: h.market, price,
                change_pct: price / prev - 1, today_pnl: pi });
  });

  if (!rows.length) throw new Error("全部持仓都没取到行情");
  const ts = Object.values(times);
  const th = CFG.mover_threshold;
  return {
    // 各市场最新报价里取**最早**的:腾讯港股免费行情延时 15 分钟,别拿 A 股时间把港股说成实时
    as_of: ts.length ? ts.sort()[0] : null,
    as_of_by_market: times,
    base_currency: CFG.base_currency,
    fx_hkd: fx, fx_stale: fxStale,
    today_pnl: pnl,
    today_pct: prevVal ? pnl / prevVal : null,
    total_value: val,               // 只算股票
    cash: cashTotal(),              // 现金只加进显示的市值,不进今日盈亏 / 涨跌幅
    mover_threshold: th,
    movers: rows.filter(r => Math.abs(r.change_pct) >= th)
                .sort((a, b) => Math.abs(b.change_pct) - Math.abs(a.change_pct)),
    errors,
  };
}

/* ---------------- 渲染 ---------------- */

const $ = id => document.getElementById(id);
const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
let last = null;          // 上次成功的数据,失败时保留显示

// 取整后为 0 → 中性色、不带正负号
function tone(v) { return v > 0 ? "up" : v < 0 ? "down" : "zero"; }
function money(v) {
  const r = Math.round(v);
  if (r === 0) return ["0", "zero"];
  return [(r > 0 ? "+" : "−") + int.format(Math.abs(r)), tone(r)];
}
function pct(v) {
  const r = Math.round(v * 10000) / 100;      // 小数 → 两位百分数
  if (r === 0) return ["0.00%", "zero"];
  return [(r > 0 ? "+" : "−") + Math.abs(r).toFixed(2) + "%", tone(r)];
}
function set(el, [text, cls], base) { el.textContent = text; el.className = base + " " + cls; }

function render(d) {
  // 两个市场分开写:只写一个时间时,A股已经在跳而港股(午休/延时 15 分钟)没动,看着像没刷新
  const n = new Date(), p2 = x => String(x).padStart(2, "0");
  const today = `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())}`;
  const hm = t => (t.slice(0, 10) === today ? "" : t.slice(5, 10) + " ") + t.slice(11, 16);
  const by = d.as_of_by_market || {};
  const parts = [["cn", "A股"], ["hk", "港股"]].filter(([k]) => by[k]).map(([k, l]) => l + " " + hm(by[k]));
  $("asof").textContent = (parts.length ? parts.join(" · ") : "行情 --")
                          + (d.fx_stale ? " · 汇率为缓存值" : "");
  set($("pnl"), money(d.today_pnl), "pnl");
  set($("pct"), d.today_pct == null ? ["--", "zero"] : pct(d.today_pct), "pct");
  const cash = d.cash || 0;
  $("mv").textContent = "市值 " + int.format(Math.round(d.total_value + cash))
                        + (cash ? " · 含现金 " + int.format(Math.round(cash)) : "");

  const has = d.movers && d.movers.length;
  $("movers").hidden = !has;
  $("spacer").hidden = !!has;
  if (has) {
    $("movers-title").textContent = "今日异动 ≥" + Math.round(d.mover_threshold * 1000) / 10 + "%";
    $("movers-list").replaceChildren(...d.movers.map(m => {
      const li = document.createElement("li");
      const [pt, pc] = pct(m.change_pct), [mt, mc] = money(m.today_pnl);
      li.innerHTML = '<span class="name"></span><span class="tag"></span><span class="amt"></span>';
      li.children[0].textContent = m.name;
      li.children[1].textContent = pt; li.children[1].className = "tag " + pc;
      li.children[2].textContent = mt; li.children[2].className = "amt " + mc;
      return li;
    }));
  }
}

function errorLine(d) {
  if (!d.errors || !d.errors.length) return "";
  return d.errors.length + " 只未取到行情:" + d.errors.map(e => e.name).join("、");
}

let busy = false;
async function load() {
  if (busy || !$("editor").hidden) return;
  if (!(store("holdings") || []).length) {
    $("foot").textContent = "还没有持仓,点右上角「持仓」添加";
    return;
  }
  busy = true;
  const btn = $("refresh");
  btn.disabled = true;
  $("refresh-label").textContent = "刷新中…";
  try {
    const d = await computeToday();
    last = d;
    store("last", d);
    render(d);
    $("foot").textContent = errorLine(d);
  } catch (e) {
    const prefix = last ? "刷新失败,显示的是上次数据 · " : "加载失败 · ";
    $("foot").textContent = prefix + (e.message || e);
  } finally {
    btn.disabled = false;
    $("refresh-label").textContent = "刷新";
    busy = false;
  }
}

/* ---------------- 编辑持仓 ---------------- */

function openEditor() {
  $("ed-text").value = formatHoldings(store("holdings"), store("cash"));
  $("ed-msg").textContent = "";
  $("editor").hidden = false;
}
function closeEditor() { $("editor").hidden = true; }

$("edit-btn").addEventListener("click", openEditor);
$("ed-cancel").addEventListener("click", () => { closeEditor(); load(); });
$("ed-save").addEventListener("click", () => {
  const { list, cash, errors } = parseHoldings($("ed-text").value);
  if (errors.length) { $("ed-msg").className = "ed-msg"; $("ed-msg").textContent = errors.join("\n"); return; }
  store("holdings", list);
  store("cash", cash);
  store("last", null);              // 旧持仓算出来的数不能再显示
  location.reload();
});
// 用剪贴板内容整个替换编辑框(从备忘录复制好的持仓),不自动保存:看一眼再点保存
$("ed-paste").addEventListener("click", async () => {
  const msg = $("ed-msg");
  let text;
  try {
    text = await navigator.clipboard.readText();   // iOS 会弹出「粘贴」确认,点一下即可
  } catch (e) {
    msg.className = "ed-msg";
    msg.textContent = "读不到剪贴板,请在编辑框里长按粘贴。";
    return;
  }
  if (!text || !text.trim()) {
    msg.className = "ed-msg";
    msg.textContent = "剪贴板是空的,编辑框没有改。";
    return;
  }
  $("ed-text").value = text.trim();
  const { list, cash, errors } = parseHoldings(text);
  msg.className = errors.length ? "ed-msg" : "ed-msg ok";
  msg.textContent = errors.length ? errors.join("\n")
    : `已用剪贴板覆盖:${list.length} 只股票` + (cash.length ? `、${cash.length} 行现金` : "") + "。确认无误点右上角保存。";
});
$("ed-copy").addEventListener("click", async () => {
  const ta = $("ed-text");
  try {
    await navigator.clipboard.writeText(ta.value);
  } catch (e) {                     // 老系统 / 非 https:退回选中 + execCommand
    ta.focus(); ta.select(); document.execCommand("copy");
  }
  $("ed-msg").className = "ed-msg ok";
  $("ed-msg").textContent = "已复制。去备忘录粘贴保存;以后在这里粘贴回来再点保存就能恢复。";
});

/* ---------------- 启动 ---------------- */

// 离线缓存:托管站点打不开时也能打开 App(见 sw.js)
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
// 请求浏览器别自动清掉本地数据(持仓就存在这里)
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// 打开先显示上次的数(行情时间会如实显示是旧的),同时去取新的
last = store("last");
if (last && (store("holdings") || []).length) render(last);
$("refresh").addEventListener("click", load);

// 代替安卓的 onResume:切回窗口/标签页即刷新
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

// 键盘:R 刷新
document.addEventListener("keydown", e => {
  if ((e.key === "r" || e.key === "R") && !e.metaKey && !e.ctrlKey && !e.altKey && $("editor").hidden) load();
});

if (!(store("holdings") || []).length) openEditor();   // 第一次用:直接进编辑页
else load();
