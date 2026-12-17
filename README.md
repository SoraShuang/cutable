# 视频工作台

打开 <http://localhost:4400>。开机自动运行，只有本机能访问。

## 怎么用

1. **新建视频**：选一份 Obsidian 大纲，自动拆章节，在「视频素材」里建好文件夹。
2. **录制**：录好的和要用的都丢进对应章节的文件夹，不用分类。
3. **剪辑**：跟主对话说「我想剪 12-16/1-xxx，帮我想个提示词」，把提示词贴进新对话。新对话先把文件分进 `原片/` 和 `素材/`，再剪。渲出 `out/final.mp4` 并存了版本后，工作台几秒内自动显示。
4. **上传**：agent 剪完会直接传，只有你自己能看。没传上去时，点「上传到 V2 Video」补传。已经是最新版就显示「已上传 V2 Video」，没有上传按钮。

## 文件

- `server.mjs`：服务，没有依赖。
- `index.html`：网页。
- `videos.json`：每支视频的标题、发布链接、备注、V2 Video 链接和线上版本。其他内容都是现扫文件夹得来的。

剪辑规矩在 [剪辑标准/SKILL.md](../剪辑标准/SKILL.md)，做成了一个叫 `jianji` 的 skill，Claude、Codex、Gemini 都连到这一份，改它就行。

文件夹约定：`视频素材/<月-日>/<序号-章节名>/`，里面 `原片/`、`素材/` 各放各的。工作台只看文件放在哪，不猜内容；直接放在章节文件夹里的显示为「还没分类」。v2 工程可以就是章节文件夹本身，也可以是它下面的一层子文件夹。同一章有多个工程时默认用最近存过版本的，也可以在网页上选。

工作台不会删除、移动或改写任何素材。查线上版本时，它用一份临时的代码副本去问 v2，不在工程里运行。

## 重启、停掉

```sh
launchctl kickstart -k gui/$(id -u)/com.eric.videodesk   # 改了 server.mjs 后重启
launchctl bootout gui/$(id -u)/com.eric.videodesk        # 停掉
rm ~/Library/LaunchAgents/com.eric.videodesk.plist       # 以后也不自启
```

日志在 `~/Library/Logs/视频工作台.log`。QuickTime 录的 .aifc 第一次播放时会转一份小的，放在 `~/Library/Caches/视频工作台`，可以随时删。
