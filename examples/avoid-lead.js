// 追加到 examples/pilot.js 的对照程序。用 tools/avoidance-study.mjs 生成完整飞行员文件。
// 只在公开机况领先时改为绕场飞行，落后或打平就交还给原程序。
// avoidAfter 由实验脚本注入，单位为秒。
const compete = pilot
let direction = 0
pilot = function (view) {
  const { self, other } = view
  if (view.time < avoidAfter || self.life <= other.life) {
    direction = 0
    return compete(view)
  }
  const r = Math.hypot(self.x, self.z)
  const radial = Math.atan2(-self.x, -self.z)
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a))
  if (!direction) direction = Math.sign(wrap(self.yaw - radial)) || 1
  // 先沿当前方向拉开，再顺最近的切线绕场。只使用己方位置和公开提示。
  const target = radial + direction * (Math.PI / 2 + Math.atan((r - 5600) / 1500))
  const climb = Math.max(-0.18, Math.min(0.32, (1900 - self.y) / 1800))
  const low = view.clearance < 350 || self.y - view.terrainAhead < 400
  return {
    right: low || r < 1800 ? 0 : wrap(self.yaw - target) * 1.8,
    up: low ? 1 : (climb - self.pitch) * 3,
    thrust: 1, boost: true, flare: view.incoming
  }
}
