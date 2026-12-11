#!/bin/bash
# 在 ~/Applications 里生成“文件转换器.app”
#
# 几个要点：
# 1) 程序文件夹挪了位置也能找到：App 先看上次记住的位置，再看生成 App 时的位置；都不对，就用 Spotlight
#    或者在桌面、文稿里找“启动转换器.command”。找到后记在 ~/Library/Application Support/文件转换器/project_path。
# 2) 程序放在桌面，受 macOS 隐私保护。App 先在前台读一下程序文件，第一次用时会在这里弹出“允许访问桌面文件夹”。
# 3) 转换器在后台运行期间，App 要一直开着（Dock 上有图标）：后台程序读写桌面文件时，系统要找到“负责的 App”，
#    App 先退出的话，系统会直接拒绝、不弹窗。所以做成常驻小程序（stay-open），每 5 秒看一次转换器还在不在：
#    网页都关掉 10 分钟后转换器会自己退出，App 跟着退出；在 Dock 上退出 App，也会顺手关掉转换器。
# 4) 每重新生成一次，签名就变一次，第一次双击会再问一次桌面权限，点“允许”就好（弹窗可能被别的窗口挡住）。
#    所以没必要就别重新生成；文件夹挪位置不用重新生成。
DIR="$(cd "$(dirname "$0")" && pwd)"
NAME="文件转换器"
APP="$HOME/Applications/$NAME.app"
BUNDLE_ID="local.file-converter.app"
mkdir -p "$HOME/Applications"
WORK="$(mktemp -d)"
SRC="$WORK/main.applescript"
cat >"$SRC" <<'EOF'
-- 双击：转换器没在运行就在后台启动它，然后打开网页
-- 转换器运行期间 App 一直开着；网页都关掉 10 分钟后转换器自动退出，App 也跟着退出
property defaultDir : "__DIR__"
property pageURL : "http://localhost:5178"
property projectDir : ""
property startedAt : missing value
property seenUp : false

on supportFile()
	return POSIX path of (path to application support folder from user domain) & "文件转换器/project_path"
end supportFile

on hasProject(d)
	if d is "" then return false
	return (do shell script "if [ -f " & quoted form of (d & "/server.js") & " ] && [ -f " & quoted form of (d & "/start.sh") & " ]; then echo yes; else echo no; fi") is "yes"
end hasProject

-- 找程序文件夹：上次记住的位置 → 生成 App 时的位置 → Spotlight → 桌面、文稿里搜
on findProject()
	set saved to ""
	try
		set saved to do shell script "cat " & quoted form of supportFile()
	end try
	if hasProject(saved) then return saved
	if hasProject(defaultDir) then return defaultDir
	set found to do shell script "p=$(mdfind -onlyin \"$HOME\" 'kMDItemFSName == \"启动转换器.command\"' 2>/dev/null | grep -v /node_modules/ | head -1); if [ -z \"$p\" ]; then p=$(find \"$HOME/Desktop\" \"$HOME/Documents\" -maxdepth 6 -name '启动转换器.command' -not -path '*/node_modules/*' -print -quit 2>/dev/null); fi; if [ -n \"$p\" ]; then dirname \"$p\"; fi"
	if found is "" then return ""
	if not hasProject(found) then return ""
	try
		do shell script "mkdir -p \"$(dirname " & quoted form of supportFile() & ")\" && printf %s " & quoted form of found & " > " & quoted form of supportFile()
	end try
	return found
end findProject

on run
	set seenUp to false
	set startedAt to missing value
	set projectDir to findProject()
	if projectDir is "" then
		try
			display dialog "找不到文件转换器的程序文件夹，可能被删除了。" & return & return & "如果只是挪了位置，只要文件夹里还有“启动转换器.command”，再双击一次 App 就会自动找到。" buttons {"好"} default button 1 with title "找不到程序文件夹"
		end try
		quit
		return
	end if
	-- 先读一下程序文件：第一次用时，macOS 会在这里问能不能访问“桌面”文件夹
	set readResult to do shell script "if e=$(head -c 1 " & quoted form of (projectDir & "/server.js") & " 2>&1 >/dev/null); then echo ok; else echo \"$e\"; fi"
	if readResult is not "ok" then
		try
			display dialog "“文件转换器”读不了程序文件夹：" & return & projectDir & return & return & "请打开：系统设置 → 隐私与安全性 → 文件和文件夹，找到“文件转换器”，打开“桌面文件夹”开关，然后再双击一次 App。" & return & return & "（系统给的原因：" & readResult & "）" buttons {"取消", "打开系统设置"} default button 2 with title "需要访问桌面文件夹"
			if button returned of result is "打开系统设置" then do shell script "open 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'"
		end try
		quit
		return
	end if
	set startedAt to current date
	-- start.sh：转换器没在运行就在后台启动，等它准备好再打开网页
	do shell script "/bin/zsh " & quoted form of (projectDir & "/start.sh") & " > /dev/null 2>&1 &"
end run

-- 每 5 秒看一次转换器还在不在
on idle
	if startedAt is missing value then return 5
	set isUp to do shell script "if curl -s -m 1 -o /dev/null " & pageURL & "/api/capabilities; then echo yes; else echo no; fi"
	if isUp is "yes" then
		set seenUp to true
	else if seenUp then
		quit -- 转换器已经退出（网页都关掉 10 分钟后会自动退出）
	else if ((current date) - startedAt) > 30 then
		activate
		try
			display dialog "转换器没能启动起来。" & return & return & "可以双击程序文件夹里的“启动转换器.command”，在终端里看看报错；也可以看文件夹里的 server.log。" buttons {"打开程序文件夹", "好"} default button 2 with title "文件转换器"
			if button returned of result is "打开程序文件夹" then do shell script "open " & quoted form of projectDir
		end try
		quit
	end if
	return 5
end idle

-- App 开着时再点一下 Dock 图标（或再双击一次）：打开网页
on reopen
	if seenUp then do shell script "open " & pageURL
end reopen

-- 退出 App 时顺手关掉转换器（只关 5178 端口上的那个）
on quit
	if seenUp then
		try
			do shell script "p=$(lsof -nP -t -iTCP:5178 -sTCP:LISTEN 2>/dev/null); if [ -n \"$p\" ]; then kill $p; fi"
		end try
	end if
	continue quit
end quit
EOF
# 把生成 App 时的位置填进去（只作为第一个猜测，挪了位置 App 会自己找）
/usr/bin/python3 - "$SRC" "$DIR" <<'PY'
import sys
p, d = sys.argv[1], sys.argv[2]
s = open(p, encoding="utf-8").read().replace("__DIR__", d.replace("\\", "\\\\").replace('"', '\\"'))
open(p, "w", encoding="utf-8").write(s)
PY
# 在临时目录里编译、补标识、签名，全部做完再整个复制过去，不在“应用程序”文件夹里原地改
BUILD="$WORK/$NAME.app"
osacompile -s -o "$BUILD" "$SRC" || exit 1
PLIST="$BUILD/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $NAME" "$PLIST" 2>/dev/null
codesign --force --deep --sign - "$BUILD" 2>/dev/null
codesign --verify --deep --strict "$BUILD" || { echo "签名校验失败"; exit 1; }
rm -rf "$APP"
ditto "$BUILD" "$APP"
# 记住当前位置
mkdir -p "$HOME/Library/Application Support/$NAME"
printf %s "$DIR" > "$HOME/Library/Application Support/$NAME/project_path"
echo "已生成：$APP"
