# MinePix

面向像素画、逐帧动画和游戏素材制作的 Windows 桌面编辑器。从参考图、绘画与动画，到地形拼接预览、法线贴图及引擎素材导出，在一个工作区里完成。

[English](README_EN.md) · [使用指南](docs/USER_GUIDE.md)

**免费开源 · Windows x64 · 中文 / English · 源码版本 2.0.14**

[下载 Windows x64 安装包](https://github.com/Spicyfish95/minepix/releases/latest)

![MinePix 深色工作区：中央像素画布、左侧色板、右侧预览与图层、底部四帧动画时间轴](docs/images/workspace.png)

*以“林间微光”示例展示绘画与动画工作区：色板、图层、预览和时间轴同时可见。以下截图均采集自 alpha.4 桌面版。*

## MinePix 特色

### 轻量 Windows 安装包

使用 Tauri 2、Rust 和系统 WebView2；文件操作、项目存储及格式编解码由 Rust 处理。安装包复用系统 WebView2，不捆绑独立浏览器运行时；具体大小以对应版本的 Release 附件为准，安装器另有更新缓存。

### 画图块时就检查地形拼接

在图集面板设置图块自身地形及相邻地形规则，再到地形预览中检查连接效果。支持按像素自动标注，适合边绘制边检查边角与接缝。预览用于验证素材，不参与作品合成与导出。

![泥土地形预览：中央为原始图集，左侧检查拼接，右侧显示32×32图块与匹配角规则](docs/images/terrain-preview.png)

*将 dirt.ase 按 32×32 切块，使用“匹配角”自动标注，再在左侧绘制地形检查拼接。可打开[泥土匹配角示例](examples/dirt-corners.pix)体验。*

### 从像素画交付到游戏素材

除了单图、动画和精灵表，还提供 **Phaser 3 图集与动画**、**Godot 4 SpriteFrames** 导出预设。可配置裁边、打包及边缘扩展；法线贴图导出提供物体、角色、建筑、地形预设和光照预览，便于检查素材在光照下的表现。

![法线贴图导出对话框：左侧生成的法线，右侧可拖动光源的光照效果预览](docs/images/normal-map.png)

*先对照法线与光照效果，再导出保留透明度的 PNG。[使用指南](docs/USER_GUIDE.md#导出游戏素材)还展示了引擎图集导出设置。*

### 参考板随作品关联

导入多张参考图，移动、等比缩放、取色并调整叠放顺序。PIX 仅保存图片源路径及显示变换，打开时重新读取图片，不混入最终导出的画面。源文件缺失时可重新定位；旧项目中的无路径嵌入参考图会在打开时清空，保存后才写回文件。

![参考板与画布同屏：左侧保留角色和配色参考，中央编辑像素作品](docs/images/reference-board.png)

*角色设定和配色样张留在画布旁，导出时只包含作品；导入本地图片即可体验移动、缩放与取色。*

### 快速截图并收集参考

Windows 上，MinePix 在后台、鼠标已位于软件外时也可直接按住 `Alt` 启动屏幕取色；使用吸管光标，单击采色，松开或按 Esc 取消。

Windows 上按 `Ctrl+1` 进入截图模式，在鼠标所在显示器拖动框选，选区内双击或按 Enter 复制；待选时双击可截取整屏。Linux 版禁用截图和全局屏幕取色，画布吸管和画布内的 Alt 临时取色可用。鼠标位于参考栏目时按 `Ctrl+V` 导入剪贴板图片，参考、预览及地形预览的独立窗口可使用 Pin 按钮置顶。

### 保留可编辑项目，按用途交付

分块压缩的二进制 **PIX** 保存图层、帧、色板及参考图路径等编辑信息；使用 **ASE / Aseprite** 与其他编辑器交换作品。默认保存格式可选项目格式或 PNG、WebP、JPG、JPEG、SVG、ICO、GIF；图像格式保存当前帧可见合成内容，GIF 也是单帧。另可导出动画、PNG 序列及引擎图集。

Windows安装包包含独立文件夹缩略图扩展，支持PIX／ASE／ASEPRITE首帧合成预览；保留已有其他处理器及默认打开程序，查看缩略图无需启动编辑器。范围和容量见[使用指南](docs/USER_GUIDE.md)。

## 绘画与动画工具

| 工作内容 | 工具 |
| --- | --- |
| 像素绘画 | 铅笔、橡皮、填充、形状、对称绘画、图案笔刷 |
| 项目尺寸 | 无固定 32M 总像素上限，实际尺寸取决于内存及目标格式；保留层帧与文件容量边界 |
| 选区与调整 | 矩形、椭圆、套索、魔棒，保留不规则选区跨项目粘贴，按复制尺寸新建，缩放旋转，颜色调整与描边 |
| 图层与颜色 | 图层组、混合模式、RGBA、灰度与16-bit真实索引色及完整大色板、色板编辑 |
| 逐帧动画 | 帧时长、标签、洋葱皮、链接 cel、cel 范围编辑 |
| 导出路径 | 设置目录后确认直接保存，支持普通导出及按项目记忆路径的快捷导出 |
| 数据通路 | 二进制恢复／导出／窗口迁移，TypedArray 像素与按需索引色缓存，缩略图缓存、裁剪源笔画、局部撤销、恢复合并与单像素取色；[架构与验证](docs/DATA_ARCHITECTURE.md) |
| ASE 读取 | 保留 cel 源图尺寸与位置，索引模式只传索引，读取状态可见 |
| 工作区 | 可调整面板布局、多窗口、快捷键配置、项目恢复 |

## 安装与使用

下载上方安装包，以当前用户安装。安装器支持英语、简体中文及繁体中文；编辑器界面支持中文和英语。运行依赖 WebView2 Runtime，缺失时安装器会引导安装。文件默认打开方式由 Windows 管理，可通过“打开方式”选择 MinePix。

Arch Linux x64 可从 [AUR 打包目录](packaging/aur) 运行 `makepkg -si` 安装 `minepix-bin`。AUR 上架后，可用 `paru -S minepix-bin` 安装，之后用 `paru -Syu` 更新。

1. 按 `Ctrl+N` 新建画布，按 `B` 使用铅笔绘画。
2. 按 `Ctrl+S` 保存为 `.pix`，继续编辑时打开此项目。
3. 在时间轴添加帧制作动画，通过“文件 → 导出”生成交付素材。

也可打开仓库中的[蘑菇示例](examples/mushroom.pix)。更多操作见[使用指南](docs/USER_GUIDE.md)。

## 软件更新

重要作品建议保留副本。首次使用默认启用启动检查，发现新版本后自动下载；可在“帮助 → 关于”关闭，已有的开关选择会保留。也可通过“帮助 → 检查更新”手动检查。下载验证通过后会保留更新包，下次启动直接复用；点击右下角主题色更新图标（悬停提示“有可用更新”），按提示处理未保存项目。更新成功后自动清理下载包及安装临时文件。

手动下载请进入对应的 `minepix-v<版本>` Release：Windows 选择 `MinePix_<版本>_x64-setup.exe`，Linux x64 选择 `MinePix_<版本>_amd64.AppImage`（支持签名自动更新）或 `MinePix_<版本>_amd64.deb`；`.sig` 由更新器使用，无需手动打开。`tauri-latest` 保存更新频道清单。

## 开发

Windows 需要 Node.js 24、Rust stable MSVC、C++ Build Tools 和 Windows SDK；Linux 需要 Node.js 24、Rust stable 以及 WebKitGTK 4.1 / GTK 3 开发库（见[构建与发布指南](docs/RELEASING.md)）。

```powershell
npm ci
npm run desktop
```

普通 main 推送和 PR 不触发 Actions。仅推送 `minepix-v*` 标签时，工作流并行构建并测试 Windows x64 与 Linux x64 签名安装包后统一发布更新；日常开发在本地运行相关测试。

- [使用指南](docs/USER_GUIDE.md)
- [开发与验证](docs/DEVELOPMENT.md)
- [构建、签名、发布与更新](docs/RELEASING.md)
- [二进制 PIX 格式](docs/PROJECT_FORMAT.md)
- [差分更新协议](docs/DIFFERENTIAL_UPDATES.md)
- [示例作品](examples/README.md)
- [第三方许可证](THIRD_PARTY_NOTICES.md)

欢迎通过仓库 Issues 提交重现步骤和最小样例。项目使用 [MIT License](LICENSE)，第三方组件许可单独列出。
