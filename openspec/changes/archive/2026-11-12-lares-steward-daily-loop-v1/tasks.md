## 1. Transport and helpers
- [x] 1.1 `StewardTransport.briefs(limit)` (HTTP `GET /v1/steward/briefs`, mock history)
- [x] 1.2 `spendBudgetLine`, `stewardSetupNeeded`, `briefDayRows` in `lib/steward.ts`

## 2. U1 wizard
- [x] 2.1 `StewardWizard` dialog, entry on Today card and settings panel

## 3. U2 brief card
- [x] 3.1 Spend line, watched rows, decisions slot using `InboxRow`

## 4. U3 approval diff
- [x] 4.1 Digest code + word diff in `ApprovalPreviewModal`; test pins the approve payload

## 5. U4 acceptance
- [x] 5.1 「管家验收」 tab in the stats page

## 6. Verification
- [x] 6.1 vitest, typecheck, e2e `steward-daily.spec.ts`, axe 1440/1024/390 light+dark

## Backend follow-ups (wired to the delivered backend)
- [x] 7.1 `GET /v1/steward/acceptance?days=7` (`lares.steward_acceptance.v1`): per-day brief delivered, spend (used/budget/unknown), unapproved external writes. Client falls back to the overview+briefs derivation on 404.
- [x] 7.2 Days before `audit_coverage_since` read 「未知」 for external writes; footnote states the coverage date and that only Tier 2+ intents are audited.
- [x] 7.3 `ActionIntentItem.preview_before` / `preview_after` (names confirmed), plus `approved_at` and `execution_error_code` (shown as short text, raw code in `title`, when status is failed).
- [x] 7.4 Brief `delivered` / `delivered_at` / `channels`; `delivered` wins over the `message_ref` heuristic, which stays only when the field is absent.
- [x] 7.5 vitest (null handling, 404 fallback, delivered precedence, error label) and e2e D4 extended.

## 8. 收尾修复

- [x] 8.1 收件箱行按下即激活并 scrollIntoView，按钮贴视口底边时按下到松开之间被挪走、点击落空（晨报卡变高后 dispatch D4 暴露）；指针激活不再滚动，只给 J/K 键盘移动滚动
- [x] 8.2 执行失败码映射改为控制面真实错误码（execution_failed、approval_digest_mismatch、revision_conflict、resource_terminal、writer_unavailable、intent_execution_failed）
- [x] 8.3 统计页分区顺序 e2e 加入「管家验收」
