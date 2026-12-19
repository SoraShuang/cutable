# 视频工作台

日常打开 `~/Applications/cutable.app`，工作台会停在上次看的那支。网页版保留作手动备用，已停用开机自启。

## 页面

- **工作台**一次看一支视频。点左上角标题换视频。分了章节时，上方章节栏显示每章名称与 16:9 成片小图（矮窗口自动收成单行小横卡），章节多时可横向滚动。章节小图取所选工程当前分支的最新已存版，从没存过时取未存成片；只有原片、空章、最新版缺片或缺少 FFmpeg 时保留虚线占位。普通章节支持悬停点缩略图右上角 `⋯` 或右键重命名、删除（移到废纸篓，带凭据时可 8 秒内撤销），以及按住水平拖动排序；「原有内容」固定最左，「完整版」固定最右，均锁定不可改名、拖动或删除。
  - **原片**。有成片就先看成片，只有原片时停在第一条开头。点下方原片行播放，点文件名旁的「回 V3」或点左边版本切回成片。素材和还没分类的文件仍在各自行内预览。
  - **原片评论**。点输入框或按 C 暂停，写下「用这一遍」等剪辑要求，按回车发送。时间从各自文件开头算，向下取整到秒。点蓝色标记或列表时间跳回去，可以改字、删除、撤销。文件行和右栏显示这条原片的评论数，章节和版本上的数字只算成片。存了版本后原片意见仍保留。
  - **按版本看片**。左边列出所选工程在当前分支上的版本，展开时显示版本号、16:9 缩略图和修改时间（缺片显示占位图标，未存标为「未存」并带虚线框），点左上角分栏按钮可收起到 72px，只显示版本号和评论数（浏览器记住收起状态）。点版本会暂停，停在对应的同一秒，片子短就停在最后一帧。看旧版时，点时间旁的「回 V7」就能回到最新版。全屏时按 `[` 看上一版，按 `]` 看更新的一版。旧版可以刷新页面接着看，新版本出现也不会跳走。缺片时可以看评论和改动，有链接时也可以去 V2 Video 看。
  - **改变了什么**。右边切到这个标签能看当时提的要求、版本说明和改动。已知的 GPT（含 ChatGPT）、Claude、Gemini 模型显示 `logo/models/` 下的 16×16 图标（悬停显示完整模型名），未知或混写型号保持文字显示。点要求能展开全文，点改动的时间能跳到对应画面。播放时高亮对应的改动，自己滚动时会暂时停止跟随。
  - **侧栏**。宽屏展开固定为 360px、收起为 52px，只能点右上角的分栏按钮收放（不支持拖动调宽）。收起后窄条上的评论数和改动图标为只读状态提示，浏览器记住收起状态。窗口窄于 1180px 时两个标签移到播放器下方，窄于 960px 时版本也排成一行。
  - **播放和评论**：成片就在这一页看。空格播放，← → 逐帧，Shift+← → 退、进 10 秒，进度条能拖，右下角换倍速和全屏。浅色模式用白底墨色进度条，深色模式和全屏用深底黄色进度条。鼠标移入画面时，底部中央会出现一条淡淡的横条，靠近后展开成「在 0:21 评论」或「继续在 0:21 评论」。触屏暂停时直接显示。点它或按 C 就停在那一帧写，回车发送，Shift+回车换行，Esc 收起来，点笔可以直接在画面上画。在旧版上也能写评论，气泡和输入框会带上版本号。切版本、章节、工程或视频再回来，没发的字和画还在原处。手动刷新或关闭标签页会清掉草稿。
  - **评论列表**在宽屏右侧，窄屏在视频下方。保存成功后，小黄气泡会飞到新评论，右栏收起时飞到评论数，全屏或列表在屏幕外时飞到进度条上的评论点。系统开启「减少动态效果」时只高亮落点。点进度条上的评论点就能跳回那一帧，挨得近的会并成一个，再点换下一条。写完点「复制给 Agent」，或者直接跟它说「我留下评论了，你可以剪了」。Agent 存新版本时用 `--resolves` 标记改好的评论，这些评论和进度条上的点就会消失，条数也会跟着更新。列表和进度条只显示当前这一版的评论。版本上的数字是本版未处理数，章节上的数字是所选工程当前分支的未处理总数。「复制给 Agent」始终按版本分组复制整个分支的未处理评论，只有总数和本版条数不同时才在按钮上显示总数。
  - 鼠标移到某个素材上会出现删除，确认后移到 Mac 的废纸篓。剪辑工程、成片、Markdown 文稿和整个文件夹不能在这里删。剪辑工程直接读 `原片/`，删了原片会影响改剪和重新渲染。
- **视频库**（点右上角的 logo）：所有视频，进来先看「制作中」。新建视频点标题右边的加号。做完的，鼠标移到卡片上点一下勾就进「已完成」；点错了在同一个位置放回来。点「批量整理」一次选好几支。
  - 点卡片上的标题直接改名，回车或点别处保存，按 Esc 不改。只改工作台里显示的名字，文件夹不改名。
  - 每张卡片都能从视频库删除，批量整理里也可以。只拿掉卡片，电脑里的文件和 V2 Video 上的视频都不动，删完几秒内能撤销。文件夹还在也不会再冒出来；想找回来，点标题右边的加号，填同一个文件夹名，点「用它」就能放回原来的卡片。文件夹移走以后再建同名的，会当成新的一支。
- **素材库**：做视频时挑东西用，挑好点「复制给 Agent」，粘贴到剪辑对话就行。
  - **图形**：33 个讲解用的动态图形。不用点进去，每张图下面就有说明和「复制给 Agent」，配色、背景、人脸窗位这些在图形旁边，一改全部跟着变，往下翻也一直在眼前。
    - 右边一列是 43 组字体，点哪个，图形就都换成哪个，按 ↑↓ 键可以挨个比。每一行都写着「测试 Testing」，想看自己的标题就在上面打字。图形里的示例文字换中文还是英文也在这里。
    - 「口播叠加」那几个是透明底，用另一套：垫的画面、亮字暗字、强调色。看「全部」时，用「普通图形 / 口播叠加」切换现在调哪一类。可以垫上刚剪好的一帧或自己的图来选颜色。
    - 「卡片」样式只管写着「含卡片」的 4 个图形。
    - 窗口窄的时候，这些收在底部「调样子」「选字体」两个按钮里。
    - 点图进去看大图、拖时间轴，空格播放，← → 逐帧。调样子的控件还在原来的位置；名称前的小箭头回到列表，接着刚才的分类和位置看。内容在 [Graphics_library](../Graphics_library/README.md)。
  - **音乐**：试听曲库，内容在 [Music_rep](../Music_rep/曲库.md)。想加新歌就把音频发给任意对话，说「存进曲库」。

顶栏左侧显示当前视频标题（在素材库和视频库页显示「‹ 工作台」，返回离开前的视频、章节与版本；地址失效或换库时回默认页），中间留空便于桌面端拖动窗口，右侧是「素材库」与齿轮设置按钮及右上角视频库 logo。点齿轮打开设置，外观支持「浅色 / 深色 / 跟随系统」三选一（仅存 `localStorage.theme`，旧的 `light`/`dark` 原样保留，无值默认跟随系统，切换瞬间生效、多标签同步）；桌面端设置另含视频素材文件夹（含磁盘可用空间，低于 30 GB 标橙）和本地工具状态，网页版只显示外观且不拦截浏览器快捷键。硬盘剩不到 30 GB 时，顶栏右侧也会显示紧凑提醒，点击可直接打开设置。

## 怎么用

1. **新建视频**。视频库标题旁点加号，名字默认是今天的 `MM-DD`，可以直接输入喜欢的文件夹名。同一天可建多支。新建只建视频目录这一层。如果访达里已经有同名文件夹，点「用它」就能登记，保留原样。日期开头的文件夹也会自动出现在库里。
2. **放原片**。直接剪一支就点「打开文件夹」，在访达拖入录好的文件。分开剪就点「＋ 分章节」，以后点章节栏的「＋」继续加，编号从已有最大值往后排。已有原片或工程会留在「原有内容」。打开文件夹会直达当前的 `原片/`。不分章节的视频第一次点它时才建 `原片/`；分了章节的，每章的 `原片/` 在建章节时建好。旧章节没有这个子目录时打开其所在目录。
3. **交给 Agent**。在原片上写好意见，点「交给 Agent」，可以补充说明。复制后说明保存在本机，下次能接着用。粘贴到剪辑对话，内容包括当前目录、参考稿路径、原片位置、工程路径和各文件的原片评论。只有主 Agent 能改剪辑、渲染和存版本，每次渲完先保存一版再交付。成片出现后，点版本开始审片。
4. **改**：在画面底部点「在 0:21 评论」，写下要改的地方，再复制给 Agent。评论只在这台电脑上，不联网也能用。
5. **上传**。剪完后如果需要补传，在播放器下方点「上传 V7」。按钮写明要上传的最新已存版本，即使正在看旧版也一样。这里也能切换剪辑工程、去 V2 Video 和在访达显示工程。

### 只有原片时怎么开剪

1. 把原片丢进章节。
2. 对某一条、某一秒有话说 → 在原片上写评论。
3. 整体的话（这章讲什么、哪条必须用、哪条不要）→ 点「交给 Agent」，写在说明里。留空也行，AI 自己挑。
4. 点「交给 Agent」→ 复制 → 去 Codex、Claude Code 或 Antigravity 打开这支视频的文件夹，新开一个对话贴进去。
5. 一个章节一个对话，从第一版改到定稿都在这个对话里。同一个章节不要让两个对话同时改。「主对话」不是必须的，想让 AI 帮你想整支视频怎么讲才开，它只出主意，不动手剪。

## 文件

- `server.mjs` 提供本地服务。`/api/versions` 读取当前分支的版本清单，`/api/version` 取单版详情。按版本从 Git 只读查找 `.v2/commit.json` 和 `.v2/assets.json`，用该版的成片路径和哈希找到本地对象。`/version/media` 支持分段读取，`/version/frames` 提供对应的帧表。切换版本无需恢复工程或下载文件。
- `index.html`：网页，与桌面端 CuTable 共用。顶栏采用「左上下文 — 中空拖窗 — 右轻工具（素材库 / 设置）+ logo（视频库）」，外观三选一（浅色 / 深色 / 跟随系统）存于 `localStorage.theme` 并在首屏 `<head>` 同步解析。启动时探测 `GET /api/app`，网页版返回 404 不启用桌面端专属界面（设置弹窗仅显示外观）；桌面端启用 Overlay 顶栏留位与空白处拖窗、首次引导安装工具（`GET/POST /api/app/setup`）与选目录、网页版冲突遮罩、设置弹窗（目录与磁盘可用空间、本地工具行内安装与状态 / `cutable:settings`）、缺 `v2` / `ffmpeg` 提示及拖入原片（`cutable:drag`）。颜色、字体、动效都在最上面的样式里，改完刷新就生效。
- `raw.js` 负责原片播放和整秒文字评论。原片预览用 `/media` 的分段读取，不取帧表。浏览器无法解码时可在访达显示源文件。
- `.raw-comments.json` 按需保存在 `原片/` 旁，只有工作台写。`schema` 为 1，`brief` 是选填说明，`notes` 记录相对文件名、文件标识、大小、修改时间、秒数、文字和编号。能凭文件标识、大小和修改时间唯一认出的同盘改名会接回评论。文件被替换、移走或归属不清时，原评论列在「原片未找到」，可以删除，不会带进交接文字。原片意见不走 `v2 comments` 或 `--resolves`。
- `kit.js`、`music.js`：素材库的图形页、音乐页。
- `player.js` 负责按版本播放、改动定位和评论。评论保存在剪辑工程的 `.v2/comments/`，Agent 用 `v2 comments` 就能看到，存版本时加 `--resolves c1` 标记改好。为防止同一份成片连续保存后评论跟错版本，工作台只给新写的未存评论在 `~/Library/Caches/视频工作台/未存评论/` 缓存成片哈希和当时的最新版本号，按此认出第一次存下该成片的版本。只看片时不会回写评论文件。
- `icons.svg`：手绘图标，来自 [Looseleaf](https://github.com/kevintngo/looseleaf)（MIT 协议）。音量、全屏、退和进 10 秒、待上传这几个是照它的笔触自己画的。
- `logo/`：logo 原稿。`t3-icon-b.png` 是美术组定的木头工作台，T3 Code 的项目图标也用它；`mark.png` 是把它抠掉底板的小图，右上角和标签页用。`icon.svg`、`icon-1024.png` 是上一版的托盘图标。`logo/models/{gpt,claude,gemini}.svg` 为浅深通用的模型图标。
- `test-server.mjs`：改完 `server.mjs` 跑一遍 `node test-server.mjs`，只用临时文件夹和假数据，不碰真素材。
- `videos.json` 保存标题、文件夹、工程选择、V2 Video 链接、线上版本和完成状态。旧的 `outlineFile`、`headings` 和 `outline` 字段原样保留，工作台不读取这些字段。原有 `#/视频编号/大纲` 链接会打开这支视频的默认页。
- `已删除.json`：从视频库拿掉的卡片留个底，网页上不显示，要找回就跟 Agent 说。`ino` 是当时那个文件夹的系统编号，文件夹还是同一个就不再显示。
- 缩略图和转码过的录音放在 `~/Library/Caches/视频工作台`，删了会自动重做。少数 MP4 的画面和文件起点都晚于 0 秒，播放器会在这里缓存一份从 0 秒开始的副本，避免逐帧定位时跳帧。只重新封装，不重新编码，原片不变。刚删掉的评论也在那里留一天，给「撤销」用。

剪辑规矩在 [剪辑标准/SKILL.md](../剪辑标准/SKILL.md)，做成了一个叫 `jianji` 的 skill，Claude、Codex、Gemini 都连到这一份，改它就行。

文件夹约定

- 单支用 `视频名/原片/` 和 `视频名/剪辑工程/`，分章用 `视频名/1-开场/原片/` 和 `视频名/1-开场/剪辑工程/`。工程等开剪时创建，第二个可用 `剪辑工程-2/`，`素材/` 按需创建。旧章本身是工程或里面有旧名工程都能识别。多工程默认选最近存过版本的，也可在成片下方切换。「完整版」沿用原来的封面、统计与分隔规则。
- 交接时只列视频目录和当前目录第一层的 `.md` 路径，按文件名排序，跳过隐藏文件、软链接、README、AGENTS、SKILL、剪辑回报、剪辑提示词、新对话提示词、发布文案和以「剪辑交接.md」结尾的文件。工作台不读取稿件正文，也不写入或删除稿件。
- `GET /api/video?id=…` 的 `mode` 为 `single`、`chapters` 或 `mixed`。根目录对应的条目用 `name: "."` 和 `root: true`。`POST /api/new` 接收 `folder`，登记已有目录另传 `mode: "register"`。`POST /api/chapter` 接收 `id`、`name`。`POST /api/reveal` 传 `id`、`unit` 打开当前原片目录，传 `path` 在访达中选中文件。
- `GET /api/raw?id=…&unit=…` 读取原片、评论和交接信息，可传 `project` 指定当前工程。`POST /api/raw` 传 `id`、`unit` 和 `action`，支持 `add`、`edit`、`delete`、`undo`、`brief`。新增要带文件名 `file`、`fileId`、`size`、`mtimeMs`、整数秒 `at` 和 `text`，编辑和删除要带 `note` 和原文 `before`，撤销带 `token`，保存说明带 `before` 和 `brief`。服务端按顺序重读、校验再原子替换文件。

### 章节编辑与版本小图

网页版和 CuTable 共用以下接口。

- 从 `GET /api/video` 取 `chapterRev`。向 `POST /api/chapter/edit` 发送 `id`、`rev`、`action`。改名用 `rename`，传原目录名 `unit` 和不含编号的 `newName`。调序用 `reorder`，传全部普通章节的原目录名数组 `order`。删除用 `delete`，传 `unit`。原有内容和完整版不参与操作。
- 先带 `preview:true` 获取 `renamed`、`deleted`、`references`。跨章引用和删除需确认，执行时去掉 `preview` 并带上 `confirm:true`。检测范围包括工程根目录的小脚本、`scripts/`、`src/` 和渲染配置，最多检查 256 个文件、共 2 MB。脚本中的动态路径可能查不到。工作台不会改写脚本。
- 改名前请停止外部渲染。工程正在上传、检查线上状态、导入或检测到写入冲突时会返回 409。改名和调序先将目录移到同层暂名，再排他移到目标位置。工作台同步更新工程选择、链接、分支上传记录和未存评论索引。异常中断后，下次读取会按档案旁的 `.chapter-edit.json` 恢复。遇到目录身份或档案冲突会停下，请保留日志和暂名目录。
- 删除调用 Mac 废纸篓，其他章节编号不变。能验证落点时返回 `undoToken`，同一接口传 `{id,action:"undo",token:undoToken}` 可放回整章。凭据在内存中保留一小时，退出即失效。原位置被占用、已清空废纸篓或无法验证目录身份时不覆盖任何文件。
- `GET /version/thumb` 接收 `project`、`branch`、`v`、`oid`，未存版用 `v=unsaved` 和 `mtime` 代替版本号和对象标识。直接从本地成片约 12% 处抽一帧，失败回退到首帧，缓存最大 320×180 的 JPEG。缺片返回 404，版本变化返回 409。仅开放 `/logo/models/` 下的 `gpt.svg`、`claude.svg`、`gemini.svg`。

V2 Video 网页上别人留的评论不在这里显示，要看就点「去 V2 Video」。音视频素材只有你点删除并确认后才会移到废纸篓，其他时候不移动、不改写，图形库和曲库也只读。有一部分字体来自 Google Fonts，没网时那几组会显示成系统字体。查线上版本时，它用一份临时的代码副本去问 v2，不在工程里运行。

## 旧版 launchd 服务（已停用）

```sh
launchctl kickstart -k gui/$(id -u)/com.eric.videodesk   # 改了 server.mjs 后重启
launchctl bootout gui/$(id -u)/com.eric.videodesk        # 停掉
```

日志在 `~/Library/Logs/视频工作台.log`。

## 存版本

用 git 管，仓库是私有的 [video-workbench](https://github.com/SoraShuang/video-workbench)。改完跟 Agent 说「提交一下」就行，不用另外留备份。仓库里只有代码，`videos.json` 和 `已删除.json` 是自己的视频记录，只留在这台电脑上。

图形库以前的液态玻璃界面没有单独存过，留在这个仓库的标签 `old-graphics-ui` 里。想看的话：`git archive old-graphics-ui 图形库旧界面 | tar -x -C ~/Desktop`。

## CuTable 桌面版

`cutable/` 是 macOS 上的 Tauri 2 应用（**M 芯片、macOS 15 及以上完整可用**）。窗口用系统 WKWebView，接口、媒体与导入由同一进程里的 Rust 提供。构建只嵌入工作台根目录的页面、四个脚本、图标、三个模型 SVG 和 `logo/cutable-icon/mark.png`。应用包使用同目录的 `icon.icns`。素材、个人档案、字体、素材库、Node、ffmpeg 和 v2 均不随包分发。

### 首次使用与试用版打开方式

- **打开未公证试用版**：本机签名、未公证的试用包首次双击若被 macOS 拦截，请先取消提示，再去「系统设置 → 隐私与安全性」底部点「仍要打开」即可。
- **首次引导（两步）**：新用户首次打开且缺少工具时，先看到「先把工具装好」（按卡片展示 FFmpeg、v2，缺 Git 时一并出现），再进入「选「视频素材」文件夹」。老用户或工具已齐全时不会出现引导页。
- **工具装在哪**：点击安装后会弹一次系统确认，确认后将 FFmpeg（含 ffprobe）与 v2 安装到 `~/.local/bin`，不会替换电脑里已有的同名工具；安装中点「下一步」可先去选文件夹，安装会在后台继续。缺 Git 时可点「安装 Git」唤起 Apple 系统命令行工具安装。
- **跳过与补装**：引导页点「以后再说」会直接进入选文件夹；之后随时可以在右上角齿轮「设置 → 本地工具」里查看状态、行内补装、取消、重试或重新检测。关掉设置弹窗不会打断正在进行的安装，重新打开会自动接回进度。

### 构建和假数据验收

在仓库根目录运行。需要 Xcode、Rust stable，测试还需要 Node、git、ffmpeg 和 ffprobe。脚本只为当前进程补充 PATH。

```sh
./cutable/build-app.sh
"$HOME/.cargo/bin/cargo" test --manifest-path cutable/Cargo.toml --locked --release
DESK_TEST_COMMAND="./cutable/target/release/cutable --headless" node test-server.mjs
node cutable/tests/compare.mjs
node cutable/tests/extra.mjs
./cutable/tests/volume.sh
```

`test-server.mjs` 不指定命令就测网页版。路径含空格时，可用 `DESK_TEST_COMMAND='["./cutable/target/release/cutable","--headless"]'`。`compare.mjs` 对照修改前后的响应和三份记录。`extra.mjs` 对照媒体、静态文件及视频数据，另测大文件、变帧率、坏档与端口互斥。`volume.sh` 会在临时目录挂载并卸载独立的测试磁盘映像。

只选下面一种启动方式。每次生成独立的五份假工程，使用 `4682` 和 `4683`，可通过 `PORT` 和 `DESK_GUARD_PORT` 覆盖。测试需把 HOME、DESK_BIN、DESK_ROOT 和 DESK_DATA 指向同一临时目录及其内部文件。测试版拒绝上传，也不会打开访达。窗口关闭或无窗口服务停止后可以删除脚本打印的临时目录。

```sh
./cutable/demo.sh
./cutable/demo.sh --pick
./cutable/demo.sh --headless
```

`--pick` 从选目录开始，请选打印的 `root`。演示时只允许拖入本次样例目录里的文件，可以使用里面的 `second.mp4`。无窗口模式在终端按 Ctrl+C 结束。每次改过页面或 Rust 后需重新构建。

### 真窗口验收

先执行 `./cutable/build-app.sh`，再执行 `node cutable/tests/window.mjs`。脚本用独立端口、假工程和临时 APFS 磁盘映像，验证互斥提示、选库、同卷移动和撤销、跨卷取消、工具检测、最小窗口、深色、原片进度、全屏、三版缩图与模型图标、跨章确认、重排、删除和撤销。章节删除使用单独的临时废纸篓替身。运行后窗口退出，测试卷卸载，保留打印出的快照。`node cutable/tests/window.mjs` 也会验证冷启动主题、1.5 秒兜底、刷新后不重复显窗和设置里的三种外观，只覆盖测试窗口，不改系统设置。

换页验收另用 `node cutable/tests/switch.mjs`。它短暂激活测试窗口，从单支原片依次切到视频库、分章、单支原片、成片。运行时请让测试窗口保持焦点。默认只在页面内按帧记录，检查顶栏、内容、过渡图层、目标页和重载，结果写到终端打印的临时目录。加 `--browsers` 会用同一段记录代码依次打开本机 Chrome 和 Safari 对照。加 `--shots` 会另跑一遍，每次换页连续拍 8 张。

自己写脚本时先运行 `./cutable/demo.sh --pick`，等真窗口加载完成。默认地址为 `http://127.0.0.1:4682`，每次 POST 都要带完全相同的 Origin。将下例保存为 `.mjs`，把 `home` 换成本次终端打印的「临时样例」路径，在另一终端用 Node 运行。

```js
const home = '/private/tmp/desk-demo-XXXXXX'
const origin = 'http://127.0.0.1:4682'
async function drive(action) {
  const response = await fetch(origin + '/api/app/test', {
    method: 'POST', headers: {origin, 'content-type': 'application/json'},
    body: JSON.stringify(action)
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}
const waitFor = condition => drive({eval: `
  for (let i=0; i<100; i++) {
    if (${condition}) return true
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw Error('等待窗口超时')`})
console.log(await drive({eval: 'document.documentElement.dataset.app'}))
await waitFor('document.querySelector("[data-app-pick-card]")')
await drive({drag: 'enter', paths: [home + '/root'], x: 390, y: 280})
await drive({drag: 'drop', paths: [home + '/root'], x: 390, y: 280})
await waitFor('document.querySelector(".raw-player video")?.readyState >= 2')
console.log(await drive({size: [780, 560]}))
await drive({menu: 'settings'})
await waitFor('document.querySelector("#dlg[open] [data-app-recheck-tools]")')
await drive({eval: 'await new Promise(resolve => setTimeout(resolve, 250))'})
console.log(await drive({shot: '设置'}))
```

| 请求字段 | 返回和约定 |
| --- | --- |
| `eval` | `{result}`。表达式直接取值，多条语句用 `return`。等待 Promise 最多 15 秒，`undefined` 返回 `null`。脚本异常返回 `400 {error}`。 |
| `front` | `true` 激活测试窗口，确认 `{visibilityState:"visible",hasFocus:true}` 后返回，3 秒未获得焦点返回 504。 |
| `trace` | `start` 开始，`read` 读取，`stop` 结束并取回记录。最多 30 秒或 2400 帧。每帧给出时间、hash、页型、焦点、顶栏和内容可见性、过渡动画数量和最长时长、图层透明度。另有动画事件和页面事件。 |
| `shot` | 只传文件名，`.png` 可省略。返回 `{path,frame,waitedMs}`，同名替换。文件在本次临时 HOME 的 `shots/` 内。默认在前台等换页结束并连续稳定两帧再拍，最多等 3 秒。`settle:false` 立即拍，可能漏掉合成中的过渡图层。默认叠加本窗口的三个原生按钮，`frame` 表示是否取到。传 `frame:false` 只拍页面。全屏转场后等尺寸稳定再拍。 |
| `size` | `[宽,高]` 使用逻辑像素，最小 780×560，返回实际 `{width,height}`。 |
| `drag` | `enter / over / leave / drop`，坐标为窗口内的逻辑像素。`enter` 和 `drop` 都要带 `paths` 数组，只收临时 HOME 内的绝对路径。返回与 `cutable:drag` 相同的事件数据，只有 `drop` 有一次性 `ticket`，由页面消费。 |
| `menu` | `settings` 走原生菜单的事件处理，返回 `{ok:true}`。 |

本机 WebKit 27.2 在换页期间调用 `document.getAnimations()` 可能导致页面进程退出。驱动拒绝直接调用并返回 400。请先检查 HTTP 状态，再读取 `result`。用 `trace` 查看过渡，它通过 CSS 动画事件和计算样式记录，不需要截屏权限，也不采集屏幕像素。

`POST /api/app/test` 只供测试窗口。正式模式返回 404，无窗口测试进程无法执行驱动命令。快照不读取桌面、其他窗口或系统菜单。拖放从原生事件处理开始，选库走拖入文件夹的方式。

### 更新本机应用

等任务完成，用 ⌘Q 退出 CuTable。用 `cutable/target/release/bundle/macos/cutable.app` 整包替换 `~/Applications/cutable.app`，再打开。保留应用数据目录和素材目录，已有库无需重新选择或迁移。

正式启动先占 `127.0.0.1:4400`，旧标签页只收到 503，工作台使用 `127.0.0.1:4410`。若网页版还在运行，应用停在等待页，每次查询状态时重试。

首次选素材根，之后在「CuTable → 设置…」更换。`~/Library/Application Support/cutable/settings.json` 记录当前库，每个库在 `libraries/<库编号>/` 各有一份档案。首次读取所选目录下 `工作台/videos.json` 和 `工作台/已删除.json`，校验后复制，原件留在原处。若迁移中断，再选同一个目录即可重试。切回已有库沿用新档案。评论保留在原工程或单元目录，原有未存评论索引兼容读取。可重建缓存位于 `~/Library/Caches/cutable/`。手动恢复网页版时须先退出应用，并将 `DESK_ROOT` 和 `DESK_DATA` 指向当前库及迁移后的 `videos.json`。

拖入的音视频按文件分别处理。同卷移到当前目录的 `原片/`，异卷分块复制，取消时保留已完成的文件。文件夹、同名文件和其他不适用的项目会跳过。移动的撤销凭据在内存中保留一小时，退出即失效。撤销前检查文件身份、大小、修改时间和原位置，冲突时保留文件。

桌面专用 `GET /api/app` 返回 `web`、`pick` 或 `ready`、库编号、路径和工具状态。`POST /api/app/pick` 支持系统选择器及一次性拖入凭据，确认时带回 409 返回的 `ticket` 和 `confirm:true`。`POST /api/app/tools` 重查本机工具。`cutable:drag` 事件只给文件名、大小、可用性、移动方式、坐标和拖入凭据。`POST /api/app/import` 发起、取消或撤销，`GET /api/app/import?task=…` 查询进度和逐项结果。`cutable:settings` 打开设置，`POST /api/app/drag` 拖窗，`POST /api/app/quit` 退出。桌面页没有通用文件或命令权限。以后再评估会话和媒体令牌、图形库独立来源及可信清单。
