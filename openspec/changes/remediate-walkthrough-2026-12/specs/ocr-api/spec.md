# Spec Delta: OCR API（文档入口）

## ADDED Requirements

### Requirement: 文字版文档必须可在生产构建中解析

系统 SHALL 在生产构建产物中解析文字版 PDF 与 DOCX，不依赖外部 OCR 服务。

#### Scenario: 文字版 PDF 简历

- **WHEN** 用户上传一份含文字层的 PDF
- **THEN** 系统 SHALL 在 5 秒内返回提取文本
- **AND** 返回内容 SHALL 与原文主要段落一致（含中文与数字）

#### Scenario: 构建产物完整性

- **WHEN** 执行生产构建
- **THEN** 构建后检查 SHALL 断言 PDF 解析所需的 worker 资产存在
- **AND** SHALL 用一份样本文件完成一次真实解析

### Requirement: 扫描件使用本地 OCR，错误码如实

当文字层不可用（扫描件、空文字、乱码）时，系统 SHALL 使用 PaddleOCR 提取文本；OCR 不可用或超时 SHALL 返回专门的错误码。

#### Scenario: 扫描件 PDF

- **WHEN** 用户上传只有图片层的 PDF
- **THEN** 系统 SHALL 通过本地 OCR 提取文本
- **AND** 若 OCR 未配置，SHALL 返回 `ocr_not_configured` 与安装指引

#### Scenario: 损坏文件

- **WHEN** 上传的文件结构损坏或内容为空
- **THEN** 系统 SHALL 分别返回 `file_corrupt` 与 `document_text_empty`
- **AND** SHALL NOT 返回与真实原因无关的 OCR 配置错误

### Requirement: 提取失败不得静默

文档提取过程中被捕获的异常 SHALL 被记录并映射到明确错误码，不得被转换为空字符串继续下游。

#### Scenario: 解析器异常

- **WHEN** 文本解析器抛出异常
- **THEN** 系统 SHALL 记录脱敏的错误摘要
- **AND** SHALL 向上游返回可诊断的错误码
- **AND** SHALL NOT 把该文件当作“无文字”继续处理
