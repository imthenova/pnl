/* 公共配置 —— 这里不放持仓。
 * 持仓在 App 里点右上角「持仓」编辑,只存在手机本地 (localStorage),不会上传到任何地方。
 */
window.CFG = {
  base_currency: "CNY",
  mover_threshold: 0.02,          // 涨跌幅 ≥ 2% 列入「今日异动」
};
