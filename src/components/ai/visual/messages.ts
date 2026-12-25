export const visualMessages = {
  '优先选择文字对比度较高的主题，并调整强调色以使控件文字对比度至少达到 4.5:1。':
    'Prefer higher label contrast and adjust the accent for at least 4.5:1 contrast with control text.',
  本次分析所选壁纸: 'Analyze the selected wallpaper this time',
  '仅在本机估算亮度、主色与文字对比度。默认关闭，不会更改设置。':
    'Estimate brightness, dominant color and text contrast locally. Off by default. No settings are changed.',
  '正在本机分析…': 'Analyzing locally…',
  '无法分析，请重新选择已保存的不透明壁纸。':
    'Analysis unavailable. Choose a saved, opaque wallpaper.',
  '对象或权限已变化，请重新选择。': 'Selection or permissions changed. Select again.',
  本机分析: 'Local analysis',
  相对亮度: 'Relative luminance',
  主色: 'Dominant color',
  '按当前蒙版估算低对比区域（第 10 百分位），未模拟模糊与裁剪。':
    'Estimated lower contrast (10th percentile) with the current overlay, excluding blur and cropping.',
  '深色主题 · 白字': 'Dark theme · white labels',
  '浅色主题 · 深字': 'Light theme · dark labels',
  '对比度偏低，请在预览中增加蒙版浓度。': 'Low contrast. Increase the overlay in preview.',
  建议: 'Suggestion',
  本机配色: 'Local accent',
  视觉模型配色: 'Vision-assisted accent',
  控件白字: 'White control text',
  控件深字: 'Dark control text',
  '当前模型未启用或未确认支持图片，仅使用本机结果。':
    'Vision is disabled or unverified for this model. Using local results only.',
  '可选：请视觉模型另配强调色': 'Optional: ask a vision model for an alternative accent',
  接收方: 'Recipient',
  '仅发送上方所选壁纸的整图缩略图（JPEG，最长边 256 像素）和配色请求，不含路径、原图或聊天记录。可能产生费用。已发送的内容无法收回。':
    'Only the selected wallpaper above as a full-frame JPEG thumbnail (up to 256 px) and a color request. No path, original or chat history. Charges may apply. Sent data cannot be recalled.',
  仅本次允许发送: 'Allow sending once',
  不发送: 'Do not send',
  '已拒绝，未发送图片。': 'Declined. No image sent.',
  撤销授权并停止: 'Revoke and stop',
  '已停止，保留本机结果。已发送的内容无法收回。':
    'Stopped. Keeping local results. Sent data cannot be recalled.',
  '未获得有效配色，保留本机结果。': 'No valid accent received. Keeping local results.',
  预览设置差异: 'Preview settings changes',
  已与当前设置一致: 'Already matches current settings',
} as const
