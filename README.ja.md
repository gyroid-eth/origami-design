# Origami Design Playground

[English](./README.md) · **日本語**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**折り紙・切り紙構造の設計と力学解析をブラウザ上で完結させる開発環境**です。人間と AI エージェントが協働して折り構造を設計できるよう、折図のインポート・編集、ライブ折り畳み、辺接合／面接合（weld）による閉曲面・二層構造化、双安定スナップ、そして**遷移状態（エネルギー障壁）の認証解析**までを一貫して扱えます。

コアの 3D 折り畳み・折図編集・weld・自己交差判定・スナップ操作は**ブラウザ単体（Web Worker 物理ソルバ）で完結**し、ビルドもバックエンドも不要です。オプションのローカルサーバー 2 種を起動すると、AI エージェント向けリアルタイム観測・モデル台帳（Model Ledger）・Python 遷移状態解析が利用できます。

> **ライブデモ（GitHub Pages）**: リポジトリの GitHub Pages を有効化すると、`https://gyroid-eth.github.io/origami-design/` からインストール不要でそのまま起動できます。

![Origami Design Playground: 75% まで折った Waterbomb テセレーションと 2D 展開図・操作パネル](./docs/img/hero.png)

---

## クイックスタート

### 1. ローカル起動（Node.js 20 以上・`npm install` 不要）

```bash
git clone https://github.com/gyroid-eth/origami-design.git
cd origami-design
./run-demo.sh
```

表示された URL（既定: <http://localhost:8790/playground.html>）をブラウザで開きます。
`./run-demo.sh` は依存ゼロの静的サーバー（`webdemo/serve.mjs`）とローカルの `twin-server`（`:8740`）を同時に起動するため、**Model Ledger（モデル台帳）**もそのまま動作します。

静的サーバーだけ起動する場合:

```bash
npm start
# -> http://localhost:8732/playground.html
```

### 2. オプション: Python 解析器・インポータ

`.fold` / `.svg` / `.dxf` / 画像ファイルのブラウザ内自動変換（`POST /convert`）と、A↔B 遷移状態アナライザ（`scripts/analyze_ab.py`）を使う場合は Python パッケージをインストールします。

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

> **補足（Windows 等の Python パス指定）**: `webdemo/serve.mjs` は既定で `python3` を呼びます。実際の Python でない場合（Windows の Microsoft Store スタブ等）は `ORIGAMI_CONVERT_PYTHON` で指定してください（例: `ORIGAMI_CONVERT_PYTHON=C:/Python312/python.exe ./run-demo.sh`）。

開発時は tmux 上で 3 サーバー（static / twin / analyze）を自動リロード起動できます:

```bash
./webdemo/dev_servers.sh
```

---

## 主な機能

- **多形式インポート＆アプリ内 CP エディタ**: キュレーション済み **Model Library** からの読み込み、`.json` / `.fold` / `.svg` / `.dxf` / 画像のドラッグ＆ドロップ、2D 展開図パネル上でのスナップ付き折線編集（追加・移動・削除・M/V/B 変更・Undo/Redo・A4 印刷出力）。
- **2 エンジン共存のライブ折り畳み**: 大規模な平坦折りモデルを高速に折る OrigamiSimulator WebGL オラクル（`webdemo/os_oracle/`）と、非平坦自然角・閉曲面・双安定スナップ・決定性評価を担う汎用 **bar-and-hinge** Web Worker ソルバ（`solver.js` / `dynamics.mjs`）を自動ルーティング。
- **辺接合（Edge Weld）・面接合（Area Weld）・ソフトスプリング収縮**: 開いたシートの境界辺を片側ソフトスプリングで引き寄せて筒・閉曲面（Kresling 等）へ接合。さらに二層切り紙モデル向けに面同士を明示的に接合しつつ元シートのヒンジを保持する面接合（`area_weld.mjs`）にも対応。
- **双安定性＆遷移状態アナライザ（`A ↔ B`）**: 2 つの安定状態 A/B をマークし、sweep / min-mode / MGDCM 弧長法 / climbing-image chain-of-states の 4 手法で遷移状態とエネルギー障壁を計算・認証します（詳細は [docs/ANALYZER.ja.md](./docs/ANALYZER.ja.md)）。
- **リアルタイム自己交差検出**: 緩和収束ごとに非隣接パネル間の厳密な Möller 三角形交差判定（`geometry_contact.js` / `geometry_contact.py`）を自動実行し、貫通している面をハイライト表示します。
- **コンテンツアドレス型モデル台帳（Model Ledger）**: 形状・折り状態・材料・アンカー・視点をコンテンツハッシュで保存し、重複を排除しつつ設計候補や折り途中状態を比較・復元できます。
- **人間＋AI 協働設計ネイティブ**: `window.playgroundAPI`（`describe()` で機械可読な 180+ メソッドの UI↔API パリティ）、ブラウザ不要で同形 state を返す Node headless 実行環境（`webdemo/headless_session.mjs`）、実タブの state / PNG を観測できる `twin-server` を標準搭載。

| Model Library | Model Ledger |
|---|---|
| ![Model library](./docs/img/library.png) | ![Model ledger](./docs/img/ledger.png) |

---

## テスト・検証

```bash
npm run test:sanitize   # 個人パス・シークレット・除外ファイル監査
npm run test:webdemo    # webdemo 単体 Node テスト
npm run test:node       # 物理・store・台帳・weld の Node テスト
pytest                  # Python ソルバ・変換器・解析器テスト
```

---

## ロードマップ＆コントリビュート

人間・AI コーディングエージェント双方からの Issue / PR を歓迎します:

- **折順（Sequential Folding）UI**: 一括 Fold スライダを超えた部分折線駆動・保持・解放・状態分岐
- **接触応答つきライブ折り**: 層間貫通を防ぐ反発接触ポテンシャルと層順序判定
- **対話的多目的最適化**: Model Ledger と最適化器を組み合わせた剛性・収納面積・スナップ障壁の同時設計
- **インポータ＆オープンモデル拡充**: `.fold` / `.svg` / `.dxf` 精度向上とパーミッシブな幾何折図の追加

開発手順は [CONTRIBUTING.md](./CONTRIBUTING.md)、AI エージェント向け規約は [AGENTS.md](./AGENTS.md)、非公開モデルのローカル併用方法は [docs/LOCAL_MODELS.md](./docs/LOCAL_MODELS.md) を参照してください。

---

## ライセンス＆謝辞

**MIT License** で公開しています（[LICENSE](./LICENSE) / [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）。
`webdemo/os_oracle/` のライブ折りオラクルは Amanda Ghassaei, Erik Demaine, Neil Gershenfeld らによる **Origami Simulator**（MIT License）をベースにしています。
