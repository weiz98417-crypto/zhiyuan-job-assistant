# FIX-14 实现与验收记录（2026-10-28）

## 结论

FIX-14「录音连续 PCM 块按时间拼接后编码」已实现并通过定向回归、TypeScript 检查、生产构建与隔离真实页面验收。

本修复只改变录音连续块的编码边界：连续块先按采集顺序拼成一个 mono PCM，再统一重采样到 16 kHz；`encodeWav16k` 仍保留并行多声道按样本平均的 downmix 语义。

## 代码变更

- `src/lib/voice/wav-encode.ts` 新增 `encodeWavChunks16k`，按顺序复制所有 Float32 PCM 块后调用既有 WAV 编码器。
- `src/components/agent/assistant-ui/VoiceCoachBar.tsx` 使用连续块接口，停止时解绑 `onaudioprocess`，阻止停止后的晚回调污染样本，并在卸载/关闭 AudioContext 期间中止上传。
- 空录音不调用 ASR；空白 ASR 不调用 `onSendTranscript`，因此不会创建 Conversation Turn 或 Agent Run。

## 自动化证据

- `src/__tests__/voice-wav-chunks.test.ts`：8 kHz、16 kHz、44.1 kHz、48 kHz、96 kHz；不等长尾块；跨块重采样；相反相位连续块与并行声道抵消的区分；120 秒末样本；空块 WAV。
- `src/__tests__/voice-coach-bar.regression.test.tsx`：连续 85 块 7.2 秒上传长度、空录音、空 ASR、120 秒停止、重复 pointer 事件、卸载竞态与 TTS 失败反馈。
- 定向结果：3 个文件、31 tests、31 passed、0 failed。

## 隔离真实页面验收

证据目录：`.private/fix14/20261028124223076_f4d85fce/`

- e2e：`fix14-isolated-chromium` 1 test passed；真实 MiMo TTS 生成已知中文音频，真实页面录音链路上传 WAV，真实 MiMo ASR 返回完整事实，再进入同一 Conversation 的 Run 并刷新读回。
- 已知事实：保留“协助”“SQL”“团队”“五小时降低到两小时”。
- WAV 独立解析：单声道、16 kHz、PCM16、RIFF 长度一致；出站字节、SHA-256、帧数、时长、RMS、峰值均保存。
- 出站上传：`actual-upload-1.wav`，215,766 bytes，107,861 frames，6.7413125 seconds，SHA-256 `920ac661beae6efbcb22cb48e1b6ab3e3e4c225b3f59818076d767cf6a037bd5`。
- Conversation 归属：Run 与原 session 相同；独立 decoy session 保持空消息；刷新后原转写仍存在且只出现一次。
- 空白 ASR：使用受控空白响应验证，零 `/api/agent/runs` 请求且 session 消息仍为空。
- 真实模型：ASR/TTS 使用现有服务器模型配置；站内 Agent 沿用服务器现有配置；e2e 浏览器为本地 Chrome。

## 边界

该 e2e 使用受控 `MediaStream` 注入已知音频，证据明确标记 `syntheticMediaStream: true`、`physicalMicrophoneTested: false`。物理麦克风、浏览器权限和硬件链路仍由 QA-05 单独验收，不能用本记录替代。

## 审查

Standards 与 Spec 双轴审查均未发现阻断项。审查指出的低风险事项是 e2e 证据解析辅助逻辑存在少量重复，以及 evidence bag 使用宽泛记录类型；不影响本修复行为或验收结论。
