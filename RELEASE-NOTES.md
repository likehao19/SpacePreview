# SpacePreview v0.10.27

## Windows x64 便携版

- 新增 `SpacePreview-0.10.27-windows-x64-portable.zip`。完整解压后运行 `SpacePreview.exe`，需要系统已安装 WebView2 Runtime。
- 便携版保留当前用户的应用设置，升级请退出程序并下载新版 ZIP 完整替换。Release 同时提供便携包的 SHA-256 校验文件。

## 预览改进

- 修复文件夹内切换文件时旧预览堆叠的问题。复制路径和默认应用打开跟随当前选中的子文件，支持手动刷新目录，切回标签时保留已展开目录和选中文件。
- 支持在预览中输入 PDF 密码，输错后可重试。PDF 大纲按批显示，超过 1,000 项也可继续浏览。
- 支持使用密码预览 ZipCrypto 和 AES 加密 ZIP 条目，无需先解压到磁盘。
- 单个文件渲染异常时可重新加载，窗口和菜单仍可使用。

## 平台与更新

提供 Windows x64 安装程序与便携 ZIP、macOS Intel 和 Apple Silicon DMG、Linux x64 DEB 和 AppImage，以及签名更新产物。macOS 使用临时签名，Linux 应用内更新适用于 AppImage。
