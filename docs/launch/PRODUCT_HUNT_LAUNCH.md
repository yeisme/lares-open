status: draft
owner: agent/lares
updated: 2026-12-09
openspec: openspec/changes/lares-commercial-growth-launch-v1

# Lares launch copy and recording sheet

The copy below is for the integrated release. Publish the checkout and sharing claims after their acceptance items have evidence. The public project link comes from the repository's distribution metadata. Check that a signed-out reader can reach the release and follow its quick start before posting. [Release checklist](../../openspec/changes/lares-commercial-growth-launch-v1/tasks.md) · [Pricing and fulfillment](PRICING_AND_PACKAGING.md)

## Product Hunt

**Name** — Lares

**English tagline** — Run an AI team on your own machine

**Description** — Give Lares a handful of project links, rank the opportunities, then put a watcher on the one you choose. An unchanged check uses zero model tokens. Try a team Pack with sample input, share a redacted interactive replay, and see which costs your weekly savings estimate assumes. Self-host with your own model key.

**中文标语** — 在自己的电脑上，带一支 AI 团队

**介绍** — 把几个项目链接贴给 Lares，按自己的时间和启动成本选出一个机会，再让哨兵盯住它。项目没变化，这次巡检就消耗零模型 Token。你可以先试跑团队包，看过样例再导入，也可以把脱敏后仍能调权重的回放发给伙伴。周报里的每项省钱估算，都能查到依据。

**Product URL / 项目入口** — [Lares](https://github.com/yeisme/lares)

### First comment from the maker

**EN** — I built Lares around a question I kept asking after an agent finished researching projects. Which one would I actually spend a weekend on? A ranked list helped, but I wanted to change the weights, check the sources, and know when the answer changed. That's the sequence in the demo. Move the startup-cost slider, pick a repo, then look at the receipt for a quiet watcher check. If you share the matrix, a friend can try their own weights in the exported file. I'd love to hear which input most changes your decision.

**中文** — 我做 Lares 时，最想回答的是一个很小的问题。看完一批开源项目，这个周末到底值得试哪个？拿到一份排名之后，我还想自己改权重、看原文，选定一个项目后继续盯版本。演示里就是这三步。你可以把矩阵导成一个脱敏文件，发给伙伴，让对方按自己的条件再选一次。你会先调哪项权重？

## Hacker News · Show HN

**EN title** — Show HN: Lares, a self-hosted AI workbench with token-free change checks

**EN post** — Lares runs a Bun control plane backed by local PGlite or self-hosted PostgreSQL. Its Go execution node talks over stdio and opens zero listening ports. To try it, follow Quick Start, give the research view two public repository links and adjust the opportunity weights. A release watcher can compare state without calling a model. Inspect its receipt, then open the HTML export offline and rerank the same candidates. I’m interested in how people handle unreliable external actions. In Lares an unknown run stays available for reconciliation before another side effect is considered. [Source and quick start](https://github.com/yeisme/lares)

**中文标题** — Show HN: Lares，自托管 AI 工作台，版本无变化时巡检零 Token

**中文正文** — 控制面用 Bun 和 PGlite，也支持自托管 PostgreSQL。Go 执行节点只走 stdio，本身不监听端口。按 Quick Start 启动后，可以贴两个公开仓库链接，在机会矩阵里调整权重，再给选中的仓库建一个 Release 哨兵。打开巡检回执可以核实模型用量。把矩阵导成 HTML，断网后还能自己重排。我们也想听听大家怎样处理外部操作回执丢失的情况。Lares 会把这类操作留在收件箱等对账。[源码与启动说明](https://github.com/yeisme/lares)

## Jike · 即刻

**中文** — 你和搭档看同一批开源项目，会选中同一个吗？我用 Lares 给几个项目排了序，把「启动成本」权重调高，第一名就可能换人。脱敏矩阵可以存成一个 HTML，搭档打开就能试自己的权重。选好后挂一个 Release 哨兵，没更新的那次巡检不调用模型。想试试的朋友可以从两个链接开始。[Lares](https://github.com/yeisme/lares)

**EN** — A small experiment for two builders. Paste the same project links into Lares, share the redacted matrix as one HTML file, and each pick your own weights. Did the same project win? Put a release watcher on the winner and inspect the next unchanged check for model usage. [Try Lares](https://github.com/yeisme/lares)

## Xiaohongshu · 小红书

**中文标题** — 两个项目难选？把启动成本调高试试

**中文正文** — ① 贴项目链接，看每个候选的来源和推荐理由。② 拖动启动成本滑块，再看看榜首。③ 把监控交给哨兵，到周末导出竖版战报。读图时看清两栏：模型实际花费来自用量记录，预估省下的费用按省略的调用次数和假设单价计算。自托管 BYOK 可以免费开始。项目名 Lares，源码在 GitHub 的 yeisme/lares。

**EN title** — Two ideas for the weekend? Change one weight.

**EN caption** — Paste the links. Open the sources. Turn up the startup-cost weight and see which idea you would take on now. Add a release watcher, then use the portrait weekly poster to show what happened. The spend comes from usage records and the estimated savings have a visible unit price. Find Lares at yeisme/lares on GitHub.

## 30-second screen recording

| Time | Record on screen | English voice / 中文字幕 |
| --- | --- | --- |
| 00–05 | Paste two public repo links and open the matrix. Have a real completed research result ready for the cut. | “Which project fits one weekend?” / 哪个项目值得花一个周末？ |
| 05–10 | Open a citation, then raise startup-cost weight. Show the new top row and selected SVG bubble. | “Check the source. Pick your priorities.” / 先看原文，再调权重。 |
| 10–15 | Open the chosen release watcher's actual unchanged receipt. Keep the token count legible. | “No change. Zero model tokens on this check.” / 这次没变化，巡检零 Token。 |
| 15–20 | Show the DLP report, export the HTML and move a slider in the downloaded copy. | “The recipient can rerank it offline.” / 收到文件的人也能离线重排。 |
| 20–25 | Open a Pack trial and show its sample output and remaining runs. | “Inspect a sample before you import.” / 先看样例，再决定导入。 |
| 25–30 | Show a dated 9:16 poster with its assumptions, then the Free BYOK entry. | “See the assumptions. Try it with your own key.” / 省钱有据可查，用自己的 Key 就能开始。 |

## Founding offer for the launch page

**EN** — Self-host Lares for $0 with your own model key. For a single-seat lifetime license with Pro features and custom branding, choose Founding Member in System → License. The price is $149 once. The issuer can allocate 200 Founding seats in total. Model-provider charges are separate.

**中文** — 自托管可以从 $0 的 BYOK 版开始。在「系统 → 许可证」选择 Founding Member，可一次支付 $149 获得单席终身授权、Pro 权益和自定义品牌。创始席位总数为 200，模型费用按所用提供方结算。

## Founding Member release desk

| When | Action | Evidence to check |
| --- | --- | --- |
| Before opening | Configure the one-time $149 Founding product and exercise a signed sandbox fulfillment, a repeated delivery and the cap boundary. Record the release demo with share-safe inputs. | One order maps to one grant and at most one referral credit. Seat numbers are 1–200. Verify the live inventory source before quoting availability. |
| At launch | Publish the channel-specific copy with the demo. Lead with the Free self-hosted quick start. Offer Founding as a single-seat lifetime option with Pro features and custom branding. | Take remaining seats from confirmed allocations. If inventory cannot be reconciled, pause new Founding sales and omit the count. |
| During the day | Answer activation and BYOK questions. Reconcile paid orders against issued licenses and masked receipts. Follow up on an interrupted checkout by its existing order. | A browser redirect, pending order or referral click alone earns no seat or credit. |
| At seat 200 | Close Founding checkout and direct later customers to Free or Pro Monthly. Resolve any paid but unfulfilled order with the buyer through Polar. | Reconcile the last seat, unique orders and credited referrals before publishing a sold-out message. |
