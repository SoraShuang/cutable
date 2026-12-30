<p align="center">
  <img src="logo/cutable-icon/mark.png" width="128" alt="CuTable">
</p>

<h1 align="center">CuTable</h1>

<p align="center">
  <b>停在这一帧，告诉 AI 怎么改。</b><br>
  Mac 上的 AI 剪辑工作台。你看片、提意见，Claude 和 Codex 动手剪。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-15%2B-111111?style=flat-square" alt="macOS 15+">
  <img src="https://img.shields.io/badge/Apple%20Silicon-arm64-111111?style=flat-square" alt="Apple Silicon">
  <img src="https://img.shields.io/badge/Claude%20Code%20%7C%20Codex-f5a63c?style=flat-square" alt="Claude Code | Codex">
  <a href="https://github.com/SoraShuang/cutable#readme"><img src="https://img.shields.io/badge/简体中文-2f7de1?style=flat-square" alt="简体中文"></a>
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-8b8f96?style=flat-square" alt="English"></a>
</p>

<p align="center">
  <a href="#开始使用"><b>开始使用</b></a>
  &nbsp;·&nbsp;
  <a href="#从源码构建">从源码构建</a>
  &nbsp;·&nbsp;
  <a href="docs/手册.md">完整手册</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.webp">
    <img src="docs/images/review-light.webp" alt="在画面上圈出太阳，写下：字幕挡住太阳了，挪到左下角">
  </picture>
</p>

## 功能

<table>
  <tr>
    <td width="50%" valign="top">
      <b>停帧评论</b><br>
      看到哪里不对就停在哪里。写一句话，或者直接在画面上圈出来。
    </td>
    <td width="50%" valign="top">
      <b>边聊边剪</b><br>
      Claude Code 和 Codex 就在右边。剪到一半能插话、能停，也能贴参考图。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>几章一起剪</b><br>
      在主对话里说清要剪哪几章，它们同时开工。忙不过来还能叫帮手。
    </td>
    <td valign="top">
      <b>每一版都留着</b><br>
      换一个版本，还停在同一秒。改了什么、当时怎么说的，都记在旁边。
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>拖进来就能用</b><br>
      拖进一个乱的文件夹，AI 先看一遍，再按章排好。原来的文件夹不动。
    </td>
    <td valign="top">
      <b>按你的习惯来</b><br>
      模型和思考强度自己挑。浅色、深色，中文、英文都有。
    </td>
  </tr>
</table>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/library-dark.webp">
    <img src="docs/images/library-light.webp" alt="视频库：左边是视频，中间是各章进度，右边在主对话里一次派出两章">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/versions-dark.webp">
    <img src="docs/images/versions-light.webp" alt="改好的 V3：字幕在左下角，右边列出这一版改了什么">
  </picture>
</p>

## 小技巧

- 看片时按 <kbd>C</kbd> 停下来写评论，<kbd>↩</kbd> 发送。
- <kbd>←</kbd> <kbd>→</kbd> 一帧一帧看，加上 <kbd>⇧</kbd> 一次跳 10 秒。
- 全屏时按 <kbd>[</kbd> <kbd>]</kbd> 换版本，直接对比同一秒。
- 在对话里按 <kbd>⌘</kbd><kbd>V</kbd> 贴参考图，一条最多 4 张。

## 开始使用

1. 打开 CuTable，按提示装好 FFmpeg 和 v2，选好放视频的文件夹。
2. 在电脑上装好 [Claude Code](https://claude.com/claude-code) 或 [Codex](https://openai.com/codex)，登录一个就行。
3. 新建一支视频，拖进原片，写下想怎么剪，点「交给 Agent」。
4. 第一版剪好后，边看边写评论，再点「发给 Agent」。

> [!NOTE]
> 现在是试用版，还没有经过 Apple 公证。首次打开如被拦截，请在「系统设置 → 隐私与安全性」中点「仍要打开」。

## 从源码构建

<details>
<summary>需要 Apple 芯片的 Mac、Xcode 和 Rust</summary>

<br>

```bash
git clone https://github.com/SoraShuang/cutable.git
cd cutable
./cutable/build-app.sh
open cutable/target/release/bundle/macos/cutable.app
```

怎么测试、每个文件管什么，都在 [完整手册](docs/手册.md)。

</details>

## 许可证

[MIT](LICENSE)。模型图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，标志归各家公司所有。
