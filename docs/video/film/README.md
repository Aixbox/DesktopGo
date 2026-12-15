# DesktopGo · 重新想象你的桌面

80 秒、20 镜的品牌演示动画。主版为无旁白配乐版；30 秒版聚焦整理和搜索，15 秒版为 9:16 重构图。视频与封面在 `output/video/`，三个 48 kHz、24 位立体声干声分轨在其中的 `audio/`。均从 00:00 开始，拖入同一条时间线即可对齐。原始分轨未加母带限幅，叠加后响度与 MP4 不同。

## 修改视频

- `scenes.py`：主片镜头、屏显字、构图、片尾。`launcher.py`：演示图标库、文件夹、预览和拖放。产品镜头为依据项目界面和操作逻辑绘制的动画，未使用系统录屏。AI 响应、搜索和应用启动均为剪辑时间。
- `studio.py`：坐标、字体、渐变、几何、图片采样。`editions.py`：短版与封面独立构图及混音。`score.py`：原创器乐、海浪声、键鼠、转场音，固定随机种子，可重建。
- `timing.py`：文字出现时间和短版镜头变速。`key_audio.py`：用相同时间表对齐键盘实录，分别控制按键声与配乐。`score.py` 会同时导出未叠加键盘声的 `interface.wav` 和未降音量的 `music-bed.wav`，供短版按自己的节奏混音。
- `render.py`：80 秒横版分四段并合并。索引 0、1、2、3 分别对应 00–19、19–42、42–60、60–80 秒。已有缓存时，单独重做尾声用 `render.py 3 join`。
- 上级目录的 Markdown 是剪辑稿 02，SRT 为可选旁白的录音参考。新版从分散的工具、工程和原片切入，打开《潮汐》工程后才提出找落日照的需求。主片里的中文屏显已直接合成到画面中。工程包中 `archive/` 下的 PDF 仅保留为首版构图参考。

## Windows 下重新渲染

从仓库根目录或解压后的素材包根目录运行。使用 Python 3.12、Windows 系统字体、支持 OpenGL 和 NVENC 的 NVIDIA 显卡。素材已在包内，无需再调用生成服务。中间文件写入 `tmp/film-mix/`，重建覆盖同名成片，修改前可另存原版。

```powershell
uv venv --python 3.12 tmp/film-env
uv pip install --python tmp/film-env/Scripts/python.exe -r docs/video/film/requirements.txt
tmp/film-env/Scripts/python.exe -B docs/video/film/score.py
tmp/film-env/Scripts/python.exe -B docs/video/film/render.py
tmp/film-env/Scripts/python.exe -B docs/video/film/editions.py
```

## 美术来源

- 原始标志 `public/logo.svg`；内置海岸与星夜预设背景来自 `public/wallpapers/`。
- `assets/`：Magpie 生成的四张 3840 × 2160 素材。`blue.png` 是根据 `tide.png` 制作的同景无日版，`keys.png` 用于按键特写，`folds.png` 用于舞台与演示壁纸。
- 演示应用图标选自 [Devicon](https://github.com/devicons/devicon/tree/v2.16.0) 与 [Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji)，来源清单见 `artwork.py`，许可文本随 `assets/icons/` 提供。工程入口和部分图标由脚本直接绘制。应用名称及商标属于各自所有者。

## 机械键盘录音

`assets/keys/` 的单键采样来自 Freesound 的 [CC0](https://creativecommons.org/publicdomain/zero/1.0/) 录音。剪除头部静音，滤掉低频杂音，转成 48 kHz 单声道 WAV。

- 普通键和方向键：StavSounds，[Mechanical Keyboards](https://freesound.org/people/StavSounds/packs/42151/) 中的 Keyboard_Tactile_2、4、6、7、8、12、14（766632、766634、766637、766638、766639、766628、766630）。
- Ctrl：[mechanical key hard.wav](https://freesound.org/people/bigmonmulgrew/sounds/378085/)，bigmonmulgrew。
- 空格：[Keychron k10 space_bar](https://freesound.org/people/Sadiquecat/sounds/789630/)，Sadiquecat。
- 回车：[Enter Key Press Mechanical Keyboard](https://freesound.org/people/alpinemesh/sounds/627647/)，alpinemesh。
