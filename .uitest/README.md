# WebView 界面测试脚本（ui-dev 交付）

用 jsdom 驱动 `assets/www/` 的界面逻辑做回归。真机/浏览器不加载这些文件。

## 一次性准备
```bash
cd /root/workspace/nbs2droid/.uitest
npm i jsdom --no-audit --no-fund
python3 - <<'PY'
import pynbs, random
random.seed(7)
header = pynbs.Header(song_name="UI Integration Test", song_author="ui-dev",
    tempo=8.0, song_length=48, time_signature=4, auto_save=False,
    song_layers=5, default_instruments=16)
notes=[]
for layer in range(5):
    for t in range(0,48,2):
        notes.append(pynbs.Note(tick=t, layer=layer, instrument=[0,1,5,3,9][layer],
            key=random.choice(range(45,57)), velocity=80))
layers=[pynbs.Layer(i,"Layer %d"%i,False,100,0) for i in range(5)]
with open("test.nbs","wb") as fh:
    pynbs.Writer(fh).encode_file(pynbs.File(header=header,notes=notes,layers=layers,instruments=[]),5)
PY
```

## 跑
```bash
node test-ui.js            # 主流程 45 项：选文件/信息卡/轨道/分组/保存/转换
node test-edge.js          # 错误路径：无桥、inspect 失败、convert 失败、坏 JSON
node test-css.js           # [hidden] 层叠：弹层/卡片初始隐藏与切换
node test-scroll.js        # 布局：单层滚动、触控尺寸、主题色值
node test-e2e.js           # 端到端：UI 生成的配置交给真实 Python 引擎转换
node test-config-compat.js # 契约：UI 默认配置 == 引擎 defaultconfig
node test-interact.js      # 交互：全选/清空、未覆盖轨道提示、文件名清洗
```

注意：`test-e2e.js` / `test-config-compat.js` 会调用 `assets/py/main.py`，
会生成 `assets/py/**/__pycache__`，跑完可自行删除，**不要提交进 assets**。
