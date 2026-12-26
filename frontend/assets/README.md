# frontend/assets —— 五号位静态视觉素材

本目录是五号位的专属领地（见 `docs/TASKS.md`）。只放静态视觉素材，不放逻辑代码。

| 文件 | 说明 |
| :--- | :--- |
| `lastpixel-mark.svg` | LastPixel 标志（中心高亮的“最后像素” + 被舍弃的模糊像素），配色与 `styles.css` 的 `--accent-blue / --accent-purple / --accent-green` 一致，可用于页眉、PPT 与宣传片片头。 |
| `demo-meters/` | 电表模拟图像 10 张（AI 生成，768×768）+ `catalog.json` 清单 + `test-cases.json`（五号位视觉验收测试用例：问题/预期答案/证据区）。供 `pixel-canvas.js` 在无后端图片时作演示源图（默认 `meter-02-digital-kwh.jpg`），控制台运行 `PixelCanvas.runAllTestCases()` 可全量核验。仅用于前端视觉验收，不属于二号位的评测数据集，不得作为实验结果引用。 |
| `.gitkeep` | 占位文件，保证目录在 Git 中存在；新增素材后可保留。 |

使用约定：

- 页面引用路径统一写 `./assets/<文件名>`（相对 `frontend/index.html`）。
- 新增素材请在此表登记文件名与用途，避免与一号位页面引用脱节。
- 本目录不存放任何评测图片或原图（那是二号位 `datasets/images/` 与三号位 `sender/` 的领地）。
