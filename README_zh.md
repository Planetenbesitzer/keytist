# Keytist

[English](README.md) | 简体中文

[![GitHub Stars](https://img.shields.io/github/stars/Planetenbesitzer/keytist?style=flat&logo=github&label=Stars&color=007aff&labelColor=1d1d1f)](https://github.com/Planetenbesitzer/keytist/stargazers)

面向科研报告的本地演示文稿编辑器，采用 Keynote 风格。

![Keytist 演示中的重力调节、LaTeX 实时输入和三维粒子碰撞](doc/demo/keytist-demo-zh.webp)

- **随时编辑公式。** 独立公式和行内公式都保留 LaTeX 源码，可继续修改。
- **把网页变成互动幻灯片。** 导入完整的 HTML/CSS/JavaScript 网页，放映时可播放动画、操作控件。
- **本地保存，网页发布。** 可保存为可编辑的 JSON 源稿，也可导出在浏览器里播放的单文件 HTML。

## 本地运行

安装 **Node.js 20 或以上版本**。[下载并解压发布包](https://github.com/Planetenbesitzer/keytist/releases/latest)后，运行对应系统的启动脚本。也可从源码构建。

```sh
npm ci
npm run build
npm start
```

打开 [http://127.0.0.1:4178](http://127.0.0.1:4178)。按 **⌘S / Ctrl+S** 保存可编辑的 JSON 源稿。选择 **导出 → HTML**，即可发布保留交互的演示文稿。

## 继续编辑

同一浏览器会按文稿记住当前页、缩放、画布位置和选中元素。插页或调序后，只要原页 ID 保留，重新打开时仍能回到该页。用右上角「… → 返回上次修改的位置」可回到最近改动的页面。文稿和磁盘文件同时变化时，可先查看差异。详见[使用说明](开始使用.md#继续编辑)。

## 导出报告

- **PDF** 支持按选定范围预览。标准 PDF 使用本机 Chrome、Chromium 或 Edge 逐张纸生成，文字可选取。也可以使用浏览器的打印窗口。
- **交互幻灯片**可在 PDF 预览中暂停动画，依次冻结需要的画面。每帧会作为静态图片写入 PDF。需要保留交互时请选择 HTML。
- **PPTX** 提供可编辑的标准版和固定版式的纯图版。若放映设备缺少原字体，可选纯图版。两种模式都省略嵌入网页和动画。

## 试用样例

分享包附带五页介绍样稿的两个版本：**中文**（[可编辑 JSON](examples/Keytist介绍样稿.json)、[播放 HTML](examples/Keytist介绍样稿.html)）和 **English**（[editable JSON](examples/Introducing%20Keytist.json)、[playback HTML](examples/Introducing%20Keytist.html)）。下载 HTML 后可直接用浏览器播放；在 Keytist 中打开 JSON 可继续编辑。详见[样例用法与素材声明](examples/README.md)。

## 与 Agent 协作

本地 Agent 可通过 JSON、HTML 或浏览器 API 创建和修改幻灯片。科研报告可参考[学术幻灯片风格指南](SCIENCE_STYLE.md)。详见 [Agent 指南](AGENTS.md)和 [API 文档](doc/LOCAL_AGENT_API.md)。

## 许可与致谢

Keytist 基于 [pipipi-pikachu](https://github.com/pipipi-pikachu) 的 [PPTist](https://github.com/pipipi-pikachu/PPTist)，采用 [GNU AGPL v3.0](LICENSE) 许可。详见[上游 README](doc/README.upstream.md)和[第三方声明](doc/THIRD_PARTY_NOTICES.md)。

[Star 增长曲线](https://www.star-history.com/?repos=Planetenbesitzer%2Fkeytist&type=date)
