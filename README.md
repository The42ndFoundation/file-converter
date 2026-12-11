# file-converter

**一个在 Mac 上本地运行的“文件瘦身 + 换格式”工具。** 手机里导出的视频太大发不出去、iPhone 的 HEIC 照片别人打不开、PDF 超过了网站的上传限制、Word 要交 PDF 版——这类零碎的小事，拖进一个网页就办完，不用上传到网站，也不用记命令。

## 它是什么

它是一个本地小服务加一个网页界面。你在终端里启动它（或者点一个 App 图标），浏览器里会打开 `localhost:5178`，里面只有一块地方：把文件拖进去。

不管是照片、视频、录音、PDF 还是 Word，都在同一个页面、同一套操作里处理，一次可以混着拖很多个。你只需要回答两个问题：想压到多小（高质量 / 均衡 / 最小体积三选一），以及要不要换格式。剩下的参数它自己定。

压缩和转码不是我写的。真正干活的是 FFmpeg、sharp、Ghostscript、LibreOffice 这四个成熟的开源工具；这个项目是把它们接在一起的那一层：认出文件类型、选对工具、把“均衡”这种说法换算成具体参数、排队和显示进度、处理文件名和各种小坑。

## 为什么做

在线转换网站要先把文件上传出去，视频和证件扫描件这类文件不太想传；ffmpeg 命令行很强，但每次都得查参数；HandBrake、Squoosh 这类软件又只管一种文件。我想要的是一个**什么文件都能拖进去、不用设置一堆选项、而且不联网**的东西，所以做了这个。

所以它有几个刻意的取舍：

- **只在本机运行。** 服务只监听 `127.0.0.1`，文件全程不出这台电脑，没有账号、没有云端。
- **用“三档质量”代替专业参数。** 码率、CRF、dpi 这些都由程序按文件类型换算，界面上看不到。想知道换算成了什么，看下面的“具体怎么处理”。
- **不会越压越糟。** 同格式压缩后如果反而更大，就保留原文件；分辨率只缩小不放大。
- **一个界面管所有类型，** 而不是图片一个工具、视频一个工具。

## 适合谁，不适合谁

适合：偶尔需要压缩或转换文件的个人用户，不想装一堆软件、也不想把文件交给网站的人。

不适合：

- 需要精细控制参数的专业剪辑和转码（比如指定码率、两遍编码、字幕轨处理）——请直接用 FFmpeg 或 HandBrake。
- 需要多人共用、放到服务器上的场景——它没有登录和用户隔离，也不该暴露到公网。
- Windows 和 Linux 用户——目前只支持 macOS。

## 怎么用

1. 打开页面，把文件拖进虚线框（一次可以拖很多个，类型可以混着放）。
2. 页面里用得上的设置分组会亮起来：拖进去的有图片就亮“图片”，有视频就亮“视频”。选好输出格式。
3. 选压缩程度，点“开始处理”。每个文件有进度条，可以单独取消；失败的文件改完设置再点一次就重试。
4. 做完的文件在 `转换结果/`，也可以在页面里点“下载”，或者点“打包已完成的文件”合成一个 ZIP。另外有个“只打包成 ZIP”模式：不转换，只把拖进来的文件原样打包。

上次选的格式和分辨率会记住。

## 每种文件具体怎么处理

三档质量在各类文件里的含义不一样，下面是实际用的参数。

**图片**（sharp / libvips）
读 jpg、png、webp、avif、gif、tiff、svg；HEIC 和 BMP 先用 macOS 自带的 `sips` 转成 PNG 再处理。输出 JPG（mozjpeg）、PNG、WebP、AVIF、GIF。

- 三档对应编码质量 90 / 78 / 60；AVIF 的质量刻度和 JPEG 不一样，同样的观感数字要低一些，所以在此基础上减 20（最低 30）。
- PNG 除了“高质量”档，都会量化成 256 色调色板，这是体积能降很多的原因，也是它有损的地方。
- 按照照片里的 EXIF 方向自动转正；转 JPG 时透明区域填白。
- GIF 和 WebP 之间互转会保留动画。
- 可以限制最长边（3840 / 2560 / 1920 / 1280 / 800 px），只缩小不放大。

**视频**（FFmpeg）
`libx264` 或 `libx265`，`-preset medium`，`yuv420p`。

| | 高质量 | 均衡 | 最小体积 |
|---|---|---|---|
| H.264 CRF | 20 | 24 | 30 |
| H.265 CRF | 22 | 27 | 32 |
| VP9（WebM）CRF | 28 | 34 | 40 |
| 音轨（AAC / Opus） | 192k | 128k | 96k |

- MP4 / MOV 会加 `+faststart`；H.265 会打上 `hvc1` 标签，否则 QuickTime 和 iPhone 不认。
- 分辨率可以限制在 4K / 1080p / 720p / 480p 以内，同样只缩小不放大。
- 转 GIF 用 `palettegen` + `paletteuse` 先生成调色板，不然颜色会发灰。帧率 15 / 12 / 10，默认高度不超过 480。
- 可以只提取音轨，存成 MP3 或 M4A。
- “保持原格式”时，mp4 / mov / mkv / webm 原样输出，avi、wmv、flv 这类统一转成 mp4。
- 进度条的算法：用 `ffprobe` 读总时长，再读 `ffmpeg -progress` 输出的已处理时间。

**音频**（FFmpeg）
MP3（LAME）、M4A（AAC）、OGG（Opus），码率按三档 256k / 192k / 128k；WAV（16 位 PCM）和 FLAC 不看档位。WAV 转 WAV 本来就不会变小，界面会提示你换成 MP3 或 M4A。

**PDF**（Ghostscript）
`pdfwrite`，三档对应 Ghostscript 自带的 `/printer`、`/ebook`、`/screen` 预设，也就是把内嵌图片降到 300 / 150 / 72 dpi，并合并重复的图片。只压图片，文字和矢量图不动，所以扫描件、带大量照片的 PDF 效果最明显，纯文字的 PDF 基本压不动。

**Word / Excel / PPT 转 PDF**（LibreOffice）
`soffice --headless --convert-to pdf`。支持 doc、docx、xls、xlsx、ppt、pptx、odt、odp、ods、rtf、txt、csv、html。

- 每个任务用单独的 LibreOffice 配置目录，所以你正开着 LibreOffice 也不会冲突。
- 项目里的 `fonts.conf` 是专门给 LibreOffice 写的：它自带的 fontconfig 不认识 macOS 的字体目录，不指路的话 PDF 里的中文会整段空白（我踩过）。

**所有类型共有的行为**

- 同时最多处理 `min(3, CPU 核数 / 4)` 个文件，至少 1 个，其余排队。
- 同格式压缩后如果反而比原文件大，就直接保留原文件，并在结果里注明。
- 输出文件名：同格式压缩加 `_compressed`；换格式只换扩展名；重名自动加 `(1)`。
- 打包 ZIP 用 Python 自带的 `zipfile`，中文文件名会带上 UTF-8 标记，Windows 解压不乱码（macOS 自带的 `zip` 和 `ditto` 做不到这一点）。
- “取消”会直接结束对应的 ffmpeg / gs / soffice 进程。
- 页面每 30 秒给服务报一次到；所有页面关掉、也没有任务在跑，10 分钟后服务自己退出。

## 安装

需要 macOS 和 Node.js 18 以上。FFmpeg、Ghostscript、LibreOffice 要自己装，缺哪个，对应功能就用不了，页面上会写明缺什么、怎么装：

```bash
brew install ffmpeg ghostscript
brew install --cask libreoffice     # 只有 Word / Excel / PPT 转 PDF 需要，约 1 GB
```

```bash
git clone https://github.com/The42ndFoundation/file-converter.git
cd file-converter
npm install
npm start
```

浏览器打开 <http://localhost:5178>。换端口：`PORT=5200 npm start`。

不想占着终端的话，运行 `./start.sh`（或双击 `启动转换器.command`）：它在后台启动服务并自动打开浏览器，日志写进 `server.log`。

### 生成一个 Mac App（可选）

```bash
./制作App.sh
```

会在 `~/Applications` 生成“文件转换器.app”，之后 ⌘+空格 搜“文件转换器”就能打开。它只是个启动器，程序代码仍然在项目文件夹里，所以文件夹挪了位置也能自己找到（靠记录的路径、Spotlight，实在不行再搜桌面和文稿）。

- 项目放在“桌面”或“文稿”里时，第一次打开 macOS 会问是否允许访问这个文件夹，点“允许”。后台的 ffmpeg 读写桌面文件，是靠这个 App 在系统眼里“负责”的，所以转换器运行期间 App 会一直开着，Dock 里有图标；在 Dock 里退出 App 会顺手把转换器也关了。
- 每重新生成一次，系统会重新询问一次权限，没必要就别重复生成。

## 安全

- 只监听 `127.0.0.1`，局域网里的其他设备连不上。
- 浏览器里的任何网页都能向 localhost 发请求，所以服务会检查 `Host` 和 `Origin`：不是自己页面发来的请求直接返回 403，别的网站没法借你的浏览器让它转换文件。
- 它没有登录、没有用户隔离，不要把端口映射到公网。
- 转换来路不明的 Office / HTML 文件要小心：LibreOffice 会处理文档里引用的外部内容（比如网络图片）。

## 限制

- 只能在 macOS 上用（用了 `sips`、`open` 和 macOS 的字体目录）。
- 没有对几个 GB 的大视频做特别优化，会很慢，但进度和取消是正常的。
- 本项目不包含也不分发 FFmpeg、Ghostscript、LibreOffice，只调用你自己装的版本。Homebrew 的 FFmpeg 带 GPL 组件，Ghostscript 是 AGPL；如果你想把它们打包进自己的产品再发布，请先看各自的许可证。

## 文件结构

```
server.js        后台服务：接收上传、排队、调用各个工具、给出进度
public/index.html  整个界面，一个文件，没有构建步骤
fonts.conf       让 LibreOffice 找到 macOS 字体
start.sh         后台启动并打开浏览器
制作App.sh        生成 Mac App
```

## 许可证

[MIT](LICENSE)
