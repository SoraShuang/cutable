<p align="center">
  <img src="logo/cutable-icon/mark.png" width="128" alt="CuTable">
</p>

<h1 align="center">CuTable</h1>

<p align="center">
  <b>Pause on a frame. Tell AI what to change.</b><br>
  An AI video editing desk for Mac. You watch and leave notes, Claude and Codex do the cutting.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-15%2B-111111?style=flat-square" alt="macOS 15+">
  <img src="https://img.shields.io/badge/Apple%20Silicon-arm64-111111?style=flat-square" alt="Apple Silicon">
  <img src="https://img.shields.io/badge/Claude%20Code%20%7C%20Codex-f5a63c?style=flat-square" alt="Claude Code | Codex">
  <a href="https://github.com/SoraShuang/cutable#readme"><img src="https://img.shields.io/badge/简体中文-8b8f96?style=flat-square" alt="简体中文"></a>
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-2f7de1?style=flat-square" alt="English"></a>
</p>

<p align="center">
  <a href="#getting-started"><b>Getting Started</b></a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build from Source</a>
  &nbsp;·&nbsp;
  <a href="docs/手册.md">Manual (Chinese)</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/review-dark.webp">
    <img src="docs/images/en/review-light.webp" alt="The sun circled on the frame, with a comment: The title covers the sun. Move it to the lower left.">
  </picture>
</p>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Comment on the frame</b><br>
      Stop wherever something looks off. Write a line, or circle it right on the picture.
    </td>
    <td width="50%" valign="top">
      <b>Edit by chatting</b><br>
      Claude Code and Codex sit beside the video. Add a note mid-edit, stop them, or paste a reference image.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Several chapters at once</b><br>
      Tell the main chat which chapters to cut, and they all start together. It can call in helpers too.
    </td>
    <td valign="top">
      <b>Every version is kept</b><br>
      Switch versions and stay on the same second. What changed and what you asked for sit right beside it.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <b>Drop in a folder and go</b><br>
      Drop in a messy folder. AI looks through it and sorts it into chapters. The original stays untouched.
    </td>
    <td valign="top">
      <b>Set it up your way</b><br>
      Pick the model and how hard it thinks. Light or dark, English or Chinese.
    </td>
  </tr>
</table>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/library-dark.webp">
    <img src="docs/images/en/library-light.webp" alt="The library: videos on the left, chapter progress in the middle, and the main chat sending out two chapters on the right">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/versions-dark.webp">
    <img src="docs/images/en/versions-light.webp" alt="V3 with the title in the lower left, and a list of what changed on the right">
  </picture>
</p>

## Tips

- Press <kbd>C</kbd> while watching to stop and write a comment, then <kbd>↩</kbd> to send it.
- <kbd>←</kbd> <kbd>→</kbd> step one frame at a time. Hold <kbd>⇧</kbd> to jump 10 seconds.
- In full screen, <kbd>[</kbd> <kbd>]</kbd> switch versions, so you can compare the same second.
- Press <kbd>⌘</kbd><kbd>V</kbd> in the chat to paste reference images, up to 4 per message.

## Getting Started

1. Open CuTable. Follow the prompts to install FFmpeg and v2, then choose the folder for your videos.
2. Install [Claude Code](https://claude.com/claude-code) or [Codex](https://openai.com/codex) on your Mac and sign in. One is enough.
3. Create a video, drop in your footage, say how you want it cut, and click “Hand Off to Agent”.
4. When the first cut is ready, comment as you watch, then click “Send to Agent”.

> [!NOTE]
> This is a preview build that Apple has not notarized yet. If macOS blocks it the first time, go to System Settings → Privacy & Security and click Open Anyway.

## Build from Source

<details>
<summary>You need a Mac with Apple silicon, Xcode, and Rust</summary>

<br>

```bash
git clone https://github.com/SoraShuang/cutable.git
cd cutable
./cutable/build-app.sh
open cutable/target/release/bundle/macos/cutable.app
```

Testing and what each file does are covered in the [manual](docs/手册.md), in Chinese.

</details>

## License

[MIT](LICENSE). Model icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons). The logos belong to their respective owners.
