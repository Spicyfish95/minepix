# 构建、签名、发布与更新

版本发布由 `minepix-v<版本号>` 标签触发。普通 main 推送不触发版本发布，也不改变用户收到的更新；Rust 依赖或缓存工作流变化时会单独预热编译缓存。应用、安装器及快捷方式统一使用 MinePix 名称；内部标识保持稳定。

## 本地构建

版本号维护在 package.json、package-lock.json、src-tauri/tauri.conf.json、Cargo.toml 和 Cargo.lock。Windows x64 NSIS 安装器采用当前用户安装，运行依赖 WebView2。执行 npm ci、npm run build、npm run package。

Linux x64 使用独立配置覆盖文件 `src-tauri/tauri.linux.conf.json`，构建 `AppImage`（用于便携运行与签名自动更新）和 `deb`（用于 Debian/Ubuntu 安装），运行依赖系统 WebKitGTK 4.1 与 GTK 3。在 Ubuntu 22.04+ 环境安装系统构建依赖（`libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf`）后执行：

```bash
export TAURI_SIGNING_PRIVATE_KEY="$HOME/.ssh/minepix-tauri.key"
npm ci
npm run package:linux
```

Linux 构建产物位于 `src-tauri/target/release/bundle/appimage/` 与 `src-tauri/target/release/bundle/deb/`；在无 FUSE 的容器或 CI 环境可附加 `APPIMAGE_EXTRACT_AND_RUN=1`。

Tauri的beforeBuildCommand执行`scripts/build-desktop.ps1`：构建前端后，使用独立锁文件、明确x64 MSVC目标及静态CRT编译`src-tauri/thumbnailer`的Release DLL到主target目录，避免Shell扩展依赖额外安装VC运行库。NSIS钩子将DLL嵌入安装器并安装到`thumbnails/<版本>/`，不将它作为Tauri运行时依赖；普通Cargo单元测试不要求已有Release DLL。版本化路径避免新版本覆盖Shell正在使用的旧映像，同版本重装跳过未更新的DLL。

当前用户注册IInitializeWithStream／IThumbnailProvider，保留Windows默认的进程隔离，不修改用户默认打开程序或已有第三方缩略图处理器。卸载只删除指向自身CLSID的扩展项及对应版本的COM注册；旧卸载器不能移除更新版本注册。被Windows占用的DLL使用NSIS重启清理机制。发布流水线新增独立DLL测试及原生COM／合成对照门禁；本机可用`scripts/test-thumbnail-registration.ps1`运行隔离安装／更新／卸载与Shell缓存测试。

签名使用环境变量 TAURI_SIGNING_PRIVATE_KEY 和 TAURI_SIGNING_PRIVATE_KEY_PASSWORD。私钥可为 Tauri 支持的文件路径或内容，不得提交或输出。固定公钥保存在 tauri.conf.json，签名必须绑定版本。

本机私钥存放于 `$env:USERPROFILE\.ssh\minepix-tauri.key`，独立公钥文件为同目录的 `minepix-tauri.key.pub`。本地签名前设置路径即可，无需复制密钥到项目目录：

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY=Join-Path $env:USERPROFILE '.ssh\minepix-tauri.key'
npm run package
```

密钥位置调整不改变已发布应用的信任关系。应用配置中保留用于验证更新的固定公钥。本机文件移动不等于远程 Secret 配置，二者独立管理。

## GitHub Actions

发布任务使用 Rust 缓存复用 Cargo 下载依赖及测试、Release 的依赖编译产物。缓存键区分工具链、依赖与构建环境；应用源码和安装包仍重新构建，测试、签名与验证照常执行。

GitHub 缓存按分支和标签隔离，不同发布标签不能直接共享彼此的缓存。因此 `rust-cache.yml` 在默认分支 main 的 Cargo 清单、锁文件、构建脚本、Linux 配置或缓存工作流变化时并行预热 Windows（`windows-2025`）与 Linux（`ubuntu-22.04`）缓存，也可在 Actions 中手动运行。两个工作流使用对应的 runner 和共享键（`windows-2025-msvc-v1` / `ubuntu-22.04-linux-v1`）；main 保存缓存，版本标签只读取。精确命中时预热任务跳过编译，缓存未命中则执行测试依赖与不打包的 Release 编译；不读取签名密钥、不上传构建资产、不发布或修改更新频道。

首次预热仍需冷编译，须等任务成功后后续发布才能受益；工具链或依赖变化时可能部分或全部重新编译。实际节省时间以远程缓存命中后的记录为准。

构建使用 Windows（`windows-2025`）与 Linux（`ubuntu-22.04`）runner、Node 24、Rust stable 和锁文件。仓库 Actions Secret `TAURI_SIGNING_PRIVATE_KEY` 保存私钥内容；只有私钥设置了密码时才需额外配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。不将本机 `.ssh` 路径作为远程 Secret 值。

版本发布工作流 `release.yml` 仅由推送 `minepix-v*` 标签触发。普通 main 推送、PR 和手动操作均不触发该发布工作流。标签运行并行执行 `windows` 与 `linux` 两个构建任务：各自完成前后端回归、前端构建、资源及仓库检查、签名安装包构建与固定公钥/版本绑定校验（`verify-release.mjs` / `verify-linux-release.mjs` 与 `update-tool`）；双平台均通过后由 `publish` 任务汇总产物，生成包含 Windows NSIS 与 Linux AppImage 的多平台 `latest.json`，上传版本资产、校验公开下载并提升更新频道；任一步失败都会停止后续步骤。

安装器和 .sig 归属对应版本 Release。latest.json 指向版本资产（包含 `windows-x86_64-nsis`、`windows-x86_64` 与 `linux-x86_64-appimage` 平台项；不提供通用 `linux-x86_64` 回退项以避免 `.deb` 安装误下载 AppImage；Windows 使用顶层差分块图 `minepixBlockmap`，Linux AppImage 使用按平台差分块图 `minepixBlockmaps["linux-x86_64-appimage"]` 并在运行态复用 `$APPIMAGE` 基线），更新频道标签为 tauri-latest；它不匹配 `minepix-v*`，不会再次触发构建。先上传并验证全部平台版本资产，最后提升频道。已发布版本资产不覆盖；频道拒绝被较低版本回退。正式版在公开资产与频道验证通过后标为 Latest，预发布版保持 Prerelease 且不占用正式版 Latest 入口。

版本标签统一使用 `minepix-v<版本号>`，例如 `minepix-v2.0.1`。已有预览版使用的 `tauri-latest` 频道地址继续保留，它与版本标签前缀分开管理。

发布前将本次变更整理到 `CHANGELOG.md` 的 `## <版本号>` 章节。生成更新清单时只提取该章节正文，保留子标题，排除“未发布”和其他版本；缺失、重复或空章节会中止生成。GitHub Release 和软件内更新说明使用同一份正文，不再显示整份历史记录。已有 Release 不会因此自动改写。

需要单独提供本次说明时，可在生成清单前设置 `MINEPIX_RELEASE_NOTES` 为 UTF-8 文件路径；该文件整体作为当前版本正文，需仅包含本次说明。发布脚本仍直接复用更新清单中的内容。

安装包统一命名为：
- Windows x64：`MinePix_<版本>_x64-setup.exe`（签名附加 `.sig`）
- Linux x64 AppImage：`MinePix_<版本>_amd64.AppImage`（签名附加 `.sig`，接入自动更新）
- Linux x64 Debian/Ubuntu：`MinePix_<版本>_amd64.deb`

本地构建、公开资产、更新 URL 和差分块图使用同一名称。已发布资产不改名；名称规则在下个新版本生效。

日常修改先在本地执行相关定向测试，再提交并执行 `git push origin main`，此时不会运行 Actions。准备发布时，同步上述五处版本号并提高版本，在 main 的待发布提交上创建与应用版本一致的新标签，再单独推送标签：

```powershell
# 将 <新版本号> 替换为已写入版本文件、且从未发布的版本号
git tag minepix-v<新版本号>
git push origin minepix-v<新版本号>
```

标签工作流通过后，用户从对应 Release 下载安装包，已安装版本从 tauri-latest 读取更新。不要移动已发布标签；同版本重新构建不能替换已发布安装包，也不能使客户端识别为新版本。main 的普通提交不会发布软件，也不会改变用户收到的更新。

## Arch Linux AUR

`minepix-bin` 的 [PKGBUILD 和 .SRCINFO](../packaging/aur) 使用正式版本的 x64 `.deb` 与标签对应的 MIT 许可证，分别固定 SHA-256。启动器让应用识别 AUR 包管理器更新模式。

正式版本的 `aur` 任务在 GitHub 公开资产和更新频道通过校验后运行，生成 `minepix-bin-aur` 工作流产物。维护者可以下载两份文件，在 Arch x64 上核对 `makepkg --printsrcinfo` 和 `makepkg --verifysource` 后执行 `bash scripts/sync-aur-package.sh <元数据目录>`。该脚本将元数据提交到 AUR，拒绝回退版本。首次提交需要已在 AUR 注册 SSH 公钥的账号。

启用自动同步时，在 GitHub Actions 配置仓库变量 `AUR_PUBLISH=true` 和仓库 Secret `AUR_SSH_KEY`，使用有权维护 `minepix-bin` 的专用密钥。流水线固定 AUR 主机公钥。未启用自动同步时，正式版仍生成元数据供人工审核和提交。

## 更新安全与验收

应用读取 https://github.com/Spicyfish95/minepix/releases/download/tauri-latest/latest.json 。要求 HTTPS、固定公钥和版本绑定签名。差分失败可完整下载，任何路径都需验证完整包签名。首次使用默认启动检查并自动下载，保留已有开关选择；待安装包跨启动重新验证复用，更新成功后清理。

发布后检查公开下载的哈希、签名，再在独立测试安装上验证更新、重启及作品保护。正在运行的应用可通过下载完成通知返回更新面板；退出后的通知激活不在当前保证范围。

## 安装与更新验收

下载后的安装器应与发布哈希一致，并通过固定公钥、版本绑定和篡改拒绝验证。随后在独立安装上验证：安装与启动、软件内发现新版本、下载、覆盖、自动重启、作品与偏好保持、文件关联和卸载清理。

生产频道专项入口：

```powershell
powershell -NoProfile -File scripts/verify-public-update.ps1 `
  -SourceInstaller '<旧版本安装器的本地路径>' `
  -TargetInstaller '<新版本安装器的本地路径>' `
  -SourceVersion '<旧版本号>' `
  -TargetVersion '<新版本号>'
```

该脚本会真实安装、运行、更新并卸载测试应用，直接使用生产 HTTPS 频道，不修改应用更新地址。需无已有测试安装、缓存或运行中的编辑器；测试完成后恢复原有偏好并检查清理结果。原始报告位于 `artifacts/native-upgrade/`。

安全检测会使专项验收失败，检测历史无法读取也不算通过。不以排除项或关闭防护代替验收，不将本机未检出解释为所有设备均不会拦截。

按本次发布约定确认 Release、公开下载和更新频道；仅在需要完整交付验收或明确要求时运行真实安装更新专项，未运行的项目不宣称通过。

发布后只在对话中告知结果，核验输出保留本地，不追加指南或单独创建核验报告提交。
