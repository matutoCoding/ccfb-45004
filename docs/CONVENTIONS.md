# 坐标与产状约定

本文件固定 CoreLog 的几何/产状约定。**改动 `core/orientation.ts`、`core/sineFit.ts`、`gen/render.ts` 前必读**，并运行 `npx vitest run`。

## 坐标系

地质坐标 (右手系 ENU)：

- `+X` = 东, `+Y` = 北, `+Z` = 天顶
- 孔深方向 = `-Z`
- 方位角：自北顺时针，`0° = 北`, `90° = 东`

产状 (attitude)：

- `dip` ∈ [0,90] 倾角
- `dipDir` ∈ [0,360) 倾向
- 平面向上法线 `n = (sinδ·sinα, sinδ·cosα, cosδ)`，δ=dip, α=dipDir。
- 法线取上半球 (z>0)；法线正负无物理意义。

## 钻孔局部系 (随孔轴倾斜)

- `u` = 孔轴单位向量，指向深部
- `v` = 参照母线方向 (⊥u，水平投影指向 `topAzimuth`)
- `w = u × v`
- 岩芯表面点：`P(θ, s) = s·u + R·(cosθ·v + sinθ·w)`，θ∈[0,2π) 为展开图圆周坐标。

## 展开图 (strip) 约定

- `x_px = θ · R · ppm` (圆周)，`y_px = 深度 · 1000 · ppm` (向下为正)
- 平面在岩芯上的迹线是正弦：`y = a·cosθ + b·sinθ + c`
- 局部法线 ∝ `(−a, −b, R·ppm)`，单位化后经 `localToWorld` 得世界法线。

## 照片 (岩芯箱) 约定

照片是**转置**的：`x = 沿孔轴 (深度)`，`y = 圆周`。把照片上的点送入 `fitSine` 时：

```
fitSine 的 x 参数 = 圆周像素
fitSine 的 y 参数 = 深度像素
```

## 滚拍偏移 (roll offset)

每格岩芯在滚拍时的起始方位与参照母线有一个偏移 `φ = rollOffsetDeg`。
照片上的圆周角 θp 与岩芯系角 θ 关系：`θ = θp + φ`。

对正弦系数做旋转：

```ts
const rot = rotateSineToFrame(fit.a, fit.b, rollOffsetDeg);
const att = attitudeFromSine(rot.a, rot.b, frame, CORE_RADIUS_MM, ppm);
```

**不做这一步，非零滚拍格的倾向会错 90°~180°。**

## 精度

`tests/pipeline.test.ts` 与 `scripts/accuracy.mjs` 验证：

- 三个钻孔全部 589 条裂隙，倾角误差最大 0.06°，倾向误差最大 0.12°。
- 要求：倾角误差 < 2°。实际远优于要求。

## 关键文件

- `src/core/orientation.ts` — 法线/产状/岩芯系/测斜插值
- `src/core/sineFit.ts` — 稳健正弦拟合
- `src/gen/truth.ts` — 测试真值 (photoSine 已烘入 roll offset)
- `src/gen/render.ts` — 合成岩芯箱照片
- `src/core/photoAnalyze.ts` — 照片检测/透视校正/光照修复/白平衡
