# Windows 安装包与免安装包

在 Windows x64 构建环境运行：

```sh
npm run desktop:package:windows
```

版本直接使用当前 `src-tauri/tauri.conf.json`，不修改版本号。产物保存在 `release/`：

- `SpacePreview-<版本>-windows-x64-setup.exe`：简体中文 NSIS 安装程序，仅为当前用户安装，使用软件图标及自定义侧栏、页眉。
- `SpacePreview-<版本>-windows-x64-portable.zip`：解压后运行 `SpacePreview.exe`，包括第三方声明及许可证。
- `SpacePreview-<版本>-windows-x64-SHA256SUMS.txt`：上述两个文件的 SHA-256。

免安装包需要 Windows 10/11 x64 及 WebView2 Runtime，不包含离线 WebView2。设置和缓存仍使用当前用户的应用数据目录，与安装版共享，不是隔离数据的便携模式。移动程序目录后，已启用的开机启动需重新设置。

## 安装界面素材

`src-tauri/installer/` 中的 BMP 使用现有软件图标生成，分别为 NSIS 推荐的 164 × 314 和 150 × 57 像素。修改图标后可在 PowerShell 中重新生成：

```powershell
& ([scriptblock]::Create((Get-Content scripts/create-installer-artwork.ps1 -Raw -Encoding UTF8))) -ScriptDirectory (Join-Path $PWD 'scripts')
```

## 发布者与 Windows 确认框

`bundle.publisher` 为 `likehao19`，用于安装包元数据。`currentUser` 安装模式不为普通安装申请管理员权限；WebView2 安装、已有的系统级安装等情况仍可能涉及系统提示。

Windows 的已验证发布者需要受信任的 Authenticode 代码签名证书。填写作者或发布者、使用自签名证书、签署 Tauri 更新包，都不能替代它。当前配置不带 Authenticode 签名，系统仍可能提示未知发布者或 SmartScreen 警告。

取得有效证书后，按 Tauri 的 `bundle.windows.certificateThumbprint` / `signCommand` 配置签名；不要把证书私钥、密码提交进仓库。现有 CI 更新签名保持独立，本地免安装打包不需要更新私钥。

参考：[Tauri Windows 安装器](https://v2.tauri.app/distribute/windows-installer/)、[Tauri Windows 代码签名](https://v2.tauri.app/distribute/sign/windows/)。
