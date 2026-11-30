# A↔B 遷移状態解析器（`scripts/analyze_ab.py`）

[English](./ANALYZER.md) · **日本語**

bar-and-hinge 折り紙モデルと2つの安定配置 **A**・**B** を与えると、解析器はその間の
**遷移状態** — スナップ障壁の高さを決める、弾性エネルギーの index-1 鞍点 — を探して
以下を報告します:

- forward（A→鞍点）/ reverse（B→鞍点）の**エネルギー障壁**
- 2状態間の**経路**（完全な 3D 配置の列として）
- 結果が **certified（確定）** か上界どまりか（後述）
- 実行可能性: 経路上の全状態がパネル自己交差フリーか

playground の **Analyze (A↔B)** パネルのバックエンドであり、コマンドラインから
単体でも動きます。

---

## 必要環境とクイックスタート

Python ＋ `numpy`, `scipy`, `matplotlib`。セットアップ不要の方法は
[uv](https://docs.astral.sh/uv/):

```bash
# リポジトリのルートから
uv run --with numpy --with scipy --with matplotlib \
  python scripts/analyze_ab.py \
    --model model.json \
    --state-a state_a.json --state-b state_b.json \
    --reaction top_ring_z \
    --saddle-method auto \
    --dump-states --out out/
```

通常は手で叩きません: `node analyze-server/analyze_server.mjs` を起動すれば
（playground の **Analyze** パネルがポート 8741 で会話します）、サーバーがこの
コマンドラインを組み立て、進捗をストリームし、結果を同梱して返します。

### 入力ファイル

- **`--model`** — playground の export（`origami_design_playground_v1` JSON・UI の
  **Model → Export → JSON**）。正準 bar-and-hinge モデル一式を含みます: ノード座標、
  バー（rest 長・axial 剛性）、ヒンジ（クリース＋パネル三角形分割の対角線、各々
  rest 角・剛性・種別・M/V）、三角形、weld 対、現在の fold-progress rest スケジュール。
- **`--state-a` / `--state-b`** — `{"positions": [[x,y,z], …]}`（モデルの正準ノード
  順）。UI では **Mark A** / **Mark B** がこれを作ります。
- **`--certify-state`** — 単一状態の certify のみ（鞍点探索なし）。スモークテスト用。

### 出力ファイル（`--out DIR`）

| ファイル | 内容 |
|---|---|
| `summary.json` | すべて: 入力 echo・端点 certify・障壁ブロック・経路行・手法診断・feasibility |
| `states/state_NNNN.json` | 経路上の各状態の完全な 3D 配置（`--dump-states` 時） |
| `energy_force_curve.png` | 経路に沿ったエネルギー（と dE/ds） |
| `progress.json` | 機械可読の進捗契約（phase / step / frac / message）— サーバーが UI にストリームするもの |

`summary.json` の主要フィールド:

- `certify.A` / `certify.B` — 端点 polish の結果: 絶対エネルギー・残差・drift・
  `branchId`（全ヒンジ二面角の符号シグネチャ＝安価な盆地指紋）・端点ごとの
  自己交差検査。
- `barrier.forward_A_to_B` / `barrier.reverse_B_to_A`・`barrier.polished_saddle`
  （エネルギー・負固有値・ラベル — 例: `confirmed_index1_chain` vs
  `upper_bound_only`）。
- `irc.path_rows[]` — 経路状態ごとの行（`state_index` が `states/` を指す・弧長・
  相対エネルギー・反応座標値）。
- `irc.landed_pair` / `irc.confirmed_connected` — 鞍点からの降下が実際にどこへ
  着地したか（後述の *確定基準* 参照）。
- `feasibility` — 端点と全経路状態の自己交差スキャン。
- `inputs.saddle_method_requested` vs `inputs.saddle_method` — 要求した手法 vs
  実際に走った手法（routing / fallback の理由つき）。

---

## 仕組み

パイプラインは5段:

**1. 端点 certify。** 各入力状態を厳密な極小へ polish（bar-and-hinge エネルギーの
L-BFGS）し、別の盆地へ drift（`branchId` 変化）・非収束・自己交差なら reject。
未確定の端点から計算した障壁は無意味なので、このゲートはスキップ不可。

**2. 手法 routing（`--saddle-method auto`）。** 両端点の接線剛性スペクトルで
分岐: 条件の良い端点（きれいなスカラー反応座標が存在）→ **sweep**、条件の悪い
端点（軟モード・特異に近い Hessian — アンカー無しシートの典型）→ **arclength**。
明示指定は尊重され、前提を満たさない場合は黙って置き換える代わりに loud に
エラーします。

**3. 鞍点探索** — 4手法のいずれか:

- **Sweep** — スカラー反応座標（ノード高さ・リング平均高さ）に沿った変位制御:
  座標を固定して残り全 DOF を緩和し、A→B へ走査。構造を実際に押す量と座標が
  一致するときだけ意味を持ちます。アンカー無しモデルでは絶対座標が剛体モードに
  退化して profile が平坦になります — 平坦は「座標が悪い」シグナルであって
  「障壁がない」ではありません。
- **Min-mode** — A–B 弦上に補間した seed が Hessian 最軟固有ベクトルに沿って登坂
  （eigenvector following）し鞍点に収束。局所遷移（1頂点の pop-through）に強い。
  既定 seed が全部井戸へ転げ戻る場合は広い seed 配置（`0.2 … 0.8`）で自動再試行し、
  `inputs.minmode_wide_fallback` に記録されます。
- **Arc length（MGDCM）** — 一般化変位制御の連続法（Yang & Shieh 1990）。平衡曲線を
  弧長でパラメタ化して追跡し、荷重・変位制御が止まる limit point（snap-back）を
  回り込みます。
- **Chain of states** — A・B に両端を固定した image 列が経路に垂直に緩和して最小
  エネルギー経路へ（string 法）。強く傾いた地形では素の string のビーズが狭い障壁
  領域から滑り落ちるため、2つの補強が正直さを保ちます: **climbing image** — 内部の
  最高エネルギー image の経路接線方向の力を反転（`F − 2(F·τ̂)τ̂`・Henkelman et al.
  2000 の upwind tangent）して鞍点へ登らせる — と、高エネルギー区間へ image を
  集める **energy 重み付き再配置**。構成的に決定的（固定 noise seed）。アンカー無し
  モデルでは pin gauge が必要です（*Gauge* 参照）。

**4. 鞍点 polish ＋確定。** 最良候補を真の停留点へ polish（RFO）し、Hessian
スペクトルの負固有値が**ちょうど1つ**（index-1）であることを検査。続いて **IRC 降下**
（intrinsic reaction coordinate — 鞍点からの最急降下・両方向）で、その鞍点が実際に
どの2つの盆地を結ぶかを判定します。

**5. Feasibility。** 全経路状態を非隣接パネル貫通で走査（Möller 三角形-三角形判定）。
bar-and-hinge エネルギーには接触項がないので、エネルギー的に成立する経路がパネルを
すり抜けることがあります — そうした経路は黙って報告せずフラグします。
`--contact penalty` は探索中から反発ペナルティ項で貫通を禁止します。

### Gauge（`--gauge-mode`）

アンカー無しモデルには零エネルギーの剛体6モードがあり Hessian が特異になります。
`projection` はスペクトル的にシフト（解析のみ・何もピン留めしない）。`pin_321` /
`pin_4corner` は 6 DOF を物理的にピン留め（3-2-1 方式）— chain 法はこれが必要です
（image が実座標に住むため）。`anchors` はモデル自身のアンカーを使用。`auto` は
手法ごとに選び、アンカー無しモデルの chain には自動で `pin_321` が付きます。

### 確定（certification）基準

障壁が **certified** と報告されるのは、3条件がすべて成立したときだけです:

1. polish 済み鞍点が **index-1**（負の Hessian 固有値がちょうど1つ）
2. IRC 降下が **A と B の両方に着地**する — 近傍の第3の極小ではなく
   （これは実際に起きます: 本物の確定鞍点が別の盆地対のものでありうる。
   `irc.landed_pair` が教えてくれます）
3. **全経路状態が自己交差フリー**

それ未満は上界（upper bound）とラベルされます。なお certified でも「見つかった中で
最低」であって「存在しうる最低」の証明ではありません — 実務上の検査は独立な第2の
手法を走らせることです。三浦シートの深い snap 状態でのテストでは、min-mode と
climbing-image chain が同じ鞍点に収束し、エネルギーは ~10⁻¹³ で一致しました。

### 手法の選び方

分水嶺は「構造を物理的に駆動する量に対応するスカラー反応座標が存在するか」:

| | アンカー無しシート・局所 pop（例: 三浦） | 駆動座標のあるアンカー付きシェル（例: Kresling 圧縮） |
|---|---|---|
| 第一選択 | **min-mode**（自動 wide-seed fallback） | **sweep**（auto が選ぶ） |
| 経路・確定 | **chain**（＋自動 pin_321） | snap-back 域の **arclength** |
| 必ず併用する検査 | 別手法とのクロスチェック | 局所化（対称性破れ）チャネル＋自己交差 |
| 避ける | sweep（絶対座標が退化） | — |

---

## オプション一覧

| オプション | 既定 | 意味 |
|---|---|---|
| `--model` | 必須 | playground_v1 モデル JSON |
| `--state-a`, `--state-b` | — | 端点状態（`positions`） |
| `--certify-state` | — | 単一状態の certify のみ |
| `--reaction` | なし | 表示/sweep 座標: `top_ring_z` か `node:<i>:z`。省略すると反応座標フリーの chain 表示 |
| `--saddle-method` | `auto` | `auto` \| `sweep` \| `minmode` \| `arclength` \| `chain` |
| `--steps`, `--refine` | 21, 25 | sweep の解像度 / 細分化 |
| `--minmode-alphas` | `0.075,0.1,0.125,0.15` | 弦上の seed 位置（全滅時は自動拡張） |
| `--minmode-maxiter` | 80 | seed ごとの登坂反復数 |
| `--arclength-initial-load` | — | MGDCM 初期増分 |
| `--arclength-max-icr` | — | MGDCM 最大増分数 |
| `--chain-images` | 既定値 | string の image 数 |
| `--chain-iterations` | 既定値 | string 緩和の反復数 |
| `--chain-climbing` / `--no-chain-climbing` | on | climbing image＋energy 重み付き再配置 |
| `--gauge-mode` | `auto` | `projection` \| `anchors` \| `pin_321` \| `pin_4corner` |
| `--contact` | `off` | `penalty` で探索中から自己接触ペナルティ |
| `--contact-d0[-scale]`, `--contact-kc[-scale]` | 0.05, 100 | 接触の活性化距離 / 剛性 |
| `--dump-states`, `--out` | — | 経路状態の書き出し / 出力ディレクトリ |

analyze サーバー（`analyze-server/`）は HTTP リクエストボディからこれら全てを転送し、
**受理したオプションを echo back**（`acceptedOptions`）し、再起動時にはディスクから
完了 job を再水和します。

---

## ファイル

| ファイル | 役割 |
|---|---|
| `scripts/analyze_ab.py` | 解析器本体: certify・routing・4つの鞍点手法・IRC・feasibility |
| `scripts/bar_hinge_static.py` | 静的 bar-and-hinge のエネルギー/勾配/Hessian コア（weld/seam 対応） |
| `scripts/geometry_contact.py` | 三角形-三角形自己交差判定と接触ペナルティ |

## 参考文献

- Liu, K. & Paulino, G.H. (2017). Proc. R. Soc. A, 473(2206) — bar-and-hinge
  定式化（MERLIN）。
- Yang, Y.B. & Shieh, M.S. (1990). AIAA Journal, 28(12) — 一般化変位制御。
  符号反転・limit point 処理のロジックは MERLIN2 の公開 MATLAB リファレンス実装に
  由来。
- Henkelman, G., Uberuaga, B.P. & Jónsson, H. (2000). J. Chem. Phys., 113(22) —
  climbing-image NEB・upwind tangent。
- E, W., Ren, W. & Vanden-Eijnden, E. (2002). Phys. Rev. B, 66(5) — string 法。
