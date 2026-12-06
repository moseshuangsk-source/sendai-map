# Sendai Map（仙台地圖）

An interactive local map of Sendai: 2D/3D views, category filters, search, place details, and in-app walking or driving directions.

# 仙台地图（Sendai Map）

本地优先的仙台互动地图：**默认 2D（Leaflet）**，可切换 **3D（MapLibre GL JS）**。分类多选筛选、搜索、地图标记、地点详情，以及 **站内 OSRM 路线规划** 与外部导航链接。界面为中文（重要名称附日文）。

## 如何打开

### 方式一：直接打开

用浏览器打开本目录下的 `index.html`。地点数据通过 `data/places-data.js` 内嵌加载，一般可在 `file://` 下显示 2D 标记与列表。

> **为何曾出现整屏 403？** 双击 `index.html`（`file://`）时，浏览器通常不发合法 `Referer`，OpenStreetMap **官方**瓦片服务器会按政策拦截。现已改用 Esri World Street Map 底图（免 API Key）；仍建议用下方本地 HTTP 打开以获得 3D／定位／路线。

> **3D、定位与站内路线建议用本地服务器**：3D 需加载本地 `data/sendai-buildings.geojson`；浏览器定位（Geolocation）与部分 `fetch` 在 `file://` 下常被限制。请用下方 HTTP 方式。

### 方式二：本地静态服务器（推荐）

```bash
cd /workspace/sendai-map
python3 -m http.server 8080
```

然后访问：<http://localhost:8080/>

`localhost` 视为安全上下文，可用于「从我的位置出发」。

## 功能概览

- **2D / 3D 切换**：顶栏「2D / 3D」；默认 2D。切换时尽量同步中心与缩放；选中地点在两种模式间保留。**请勿对 map-pane 使用 `display:none`**（MapLibre 无法在隐藏容器正确初始化）。
- **2D 地图**：Leaflet + Esri World Street Map 栅格瓦片（免 Key）。
- **3D 地图**：本地 MapLibre + OpenFreeMap 矢量样式（无 API Key），含楼宇挤出与本地商业街区示意体块。
- **站内路线（OSRM）**：详情面板中可选步行／驾车 →「从我的位置出发」或「地图选起点」；在 2D 画折线，3D 同步线层；显示距离、ETA 与步骤列表。
- **简易实况导航（非 Google 地图）**：`watchPosition` 蓝点脉冲跟随（有朝向则旋转箭头）；下一转向中文提示 + 距离；接近转弯点（约 35m）推进步骤；偏离折线（约 >40m）提示「重新规划」；可选 `speechSynthesis` 语音。完整转弯导航请用「在 Google 地图中导航」。
- **`file://` 定位**：实况 GPS 常需 `python3 -m http.server` + `http://localhost:8080/`；页面会显示中文提示。
- **分类筛选／搜索／详情／楼层 chips**：行为与此前一致；成人分类未删除，不编造未核实店名。
- **移动端**：全屏地图；顶栏「☰ 列表」打开底部抽屉；详情为底部 sheet；大触控分类 chips；`safe-area`；2D/3D 在窄屏可用。

## 网络依赖（重要）

| 用途 | 是否需要联网 | 说明 |
|------|--------------|------|
| Leaflet / MapLibre / 地点脚本 / 本地 GeoJSON | 否（本地） | `vendor/`、`data/`、`js/`、`css/` |
| 2D 底图（Esri） | **是** | ArcGIS World Street Map（免 Key；避免 OSM 官方 403 与 CARTO API Key） |
| 3D OpenFreeMap | **是** | `tiles.openfreemap.org`（无 Key） |
| 站内路线 OSRM | **是** | `router.project-osrm.org`（公共演示，无 Key，有限流） |
| 浏览器定位 | 视环境 | 需 **HTTPS 或 localhost**；用户可拒绝，界面以中文提示 |

## 目录结构

```text
sendai-map/
├── index.html
├── css/styles.css
├── js/app.js
├── data/
│   ├── places.json
│   ├── places-data.js
│   └── sendai-buildings.geojson
├── vendor/
│   ├── leaflet/
│   └── maplibre/
└── README.md
```

## 如何添加地点

1. 编辑 `data/places.json`。
2. 同步 `places-data.js`：

```bash
cd /workspace/sendai-map
python3 -c "
import json
from pathlib import Path
p = json.loads(Path('data/places.json').read_text(encoding='utf-8'))
Path('data/places-data.js').write_text(
    'window.SENDAI_PLACES = ' + json.dumps(p, ensure_ascii=False, indent=2) + ';\n',
    encoding='utf-8')
print('synced', len(p), 'places')
"
```

3. 刷新浏览器。字段与分类 id 见下文。

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | 是 | 唯一字符串 |
| `name` | 是 | 中文显示名 |
| `nameJa` | 否 | 日文名 |
| `category` | 是 | 见分类 id |
| `lat` / `lng` | 是 | 纬度 / 经度 |
| `address` / `description` / `tags` / `cuisine` / `levelLabel` / `nearbyStreet` / `services` / `hours` / `priceRange` / `nearestStation` | 否 | 详情展示用 |

### 分类 id

`restaurant` 饭店 · `cafe` Cafe · `supermarket` 超市 · `university` 大学 · `attraction` 景点 · `fuzoku` 风俗店 · `redlight` 红灯区 · `public` 公共设施 · `mall` 商场 · `figure` 手办店 · `convenience` 便利店 · `drugstore` 药妆

## 注意事项与限制

1. **OSRM 公共 API**：`router.project-osrm.org` 为演示服务，**可能限流或中断**；路线为道路网络估算，室内／步行道可能不准。生产环境请自建 OSRM 或换商用路由。
2. **定位**：需安全上下文（HTTPS／localhost）；拒绝权限时会中文提示，可改用「地图选起点」。
3. **`file://`**：2D 列表可用；3D GeoJSON、`fetch` 路线、定位建议改用本地 HTTP。
4. **示意坐标与体块**：部分地点与 `sendai-buildings.geojson` 为公开信息估算，非测绘精度。
5. **成人分类**：以区域说明为主，不编造未核实店名；遵守当地法律与年龄限制（日本一般为 20 岁）。
6. **楼层 chips**：仅少数商场示意，非室内地图。

## 技术说明

- 无构建工具，纯静态 HTML/CSS/JS
- 2D／3D 共用筛选与选中状态；路线在两种模式下均可绘制
- 3D 样式：`https://tiles.openfreemap.org/styles/liberty`

## 打包下载

同级目录压缩包：`/workspace/sendai-map.zip`
