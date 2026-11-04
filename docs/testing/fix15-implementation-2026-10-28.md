# FIX-15 实现与验收记录（2026-10-28）

## 实现

- \`src/lib/server/mimo-voice.ts\` 在 WAV 进入 MiMo ASR 前解析 RIFF、PCM16、声道、采样率、帧边界和峰值/RMS；损坏、全零和低噪音频在服务端返回明确 400，不调用上游，不生成“嗯”等假转写。
- \`VoiceCoachBar\` 在上传前拒绝无样本和低峰值录音；TTS 只有收到 \`playing\` 或确认 \`play()\` 后才进入“正在播报”，播放拒绝会重试一次并保留文字回复，播放未确认不会显示为正在播报。
- 语音模式停止、会话卸载和晚回包继续沿用代际/AbortController 清理，不复活旧音频。

## 自动化回归

\`src/__tests__/voice-mimo.test.ts\`、\`src/__tests__/voice-coach-bar.regression.test.tsx\`、\`src/__tests__/voice-wav-chunks.test.ts\`：37 tests，37 passed，0 failed。

覆盖零 PCM、低噪、损坏 WAV、弱音正常请求、播放拒绝两次、首次拒绝后重试成功、TTS 429、200 但未开始播放、停止和晚回包。FIX-14 的连续块编码回归仍在同一批中。

## 验证状态

- TypeScript：通过。
- 定向 ESLint：0 errors；保留 5 个 warning，其中 React effect 与服务端 \`require\` 是既有规则告警，3 个 \`_source\` 是测试替身参数告警。
- 隔离真实 provider e2e 使用新批次 \`.private/fix14/20261028131331890_4527d47d/e2e/summary.md\`，1/1 通过；正常已知语音经过真实 MiMo ASR，确认新增静音门禁没有误伤正常音频。
- FIX-15 的真实硬件听感与浏览器权限分支仍属于 QA-05/真实设备验收，不能用 jsdom 替代。
- PG 全量套件本轮为 2558 tests：2316 passed、0 failed、239 skipped，Vitest JSON 将 \`fix08-resume-integrity.postgres.test.ts\` 报告为 3 个并行夹具竞态；该文件单独复跑 14/14 通过，失败与 FIX-15 无关。
- 尚未提交、推送或部署。
