# SpacePreview v0.10.29

## Windows 自动更新

- 修复旧版安装路径可能在更新时被重置到 C 盘的问题。安装程序会识别旧版登记的自定义安装目录，并优先保留当前已安装的位置。详见 #13。
- 如果之前已在 C 盘和 D 盘分别安装，本次更新不会自动迁移或删除已有副本。

## 浏览器多标签预览

- 修复无本地路径的文件在同名、大小和修改时间相同时可能显示上一份内容的问题。现在选择不同的文件会分别打开标签页。详见 #14。
- 感谢 [@DBrotkatze](https://github.com/DBrotkatze) 在 #15 中提交修复和回归测试。

## 平台与更新

提供 Windows x64 安装程序与便携 ZIP、macOS Intel 和 Apple Silicon DMG、Linux x64 DEB 和 AppImage，以及签名更新产物。macOS 使用临时签名，Linux 应用内更新适用于 AppImage。
