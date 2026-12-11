## 1. Implementation
- [x] 1.1 Rename scene labels and hints in zh-CN and en; update in-page copy (今天 / 工作 / 资料 / 设置 / 模板)
- [x] 1.2 Give `scenes.ts` a `rail` placement (`main`, `foot` or `none`) and `also` parent paths; add `navActive`; render the rail as `Link` with an explicit `aria-current`
- [x] 1.3 Remove 舞台 from the mobile 更多 sheet, which now holds 设置, 模板 and 统计
- [x] 1.4 Add `ParentCrumb` and `SceneLink`; add crumbs to 模板 and 统计; link to 模板 from Bots 管理 and the new-Bot dialog, and to 统计 from 设置
- [x] 1.5 Add the alias routes `#/today`, `#/work`, `#/settings` and `#/templates`
- [x] 1.6 Collapse the today-page office stage by default and keep the full-stage link visible
- [x] 1.7 Make the stats tables focusable regions

## 2. Verification
- [x] 2.1 Unit: mobile-tabs and foundations i18n expectations
- [x] 2.2 e2e `lares-ia.spec.ts` I1–I5: rail order and labels, parent highlight, crumbs, aliases, templates link, and axe at light and dark × 1440, 1024 and 390
- [x] 2.3 Update `social-workos-stage-market` and `mobile-motion` for the new rail and the collapsed stage
- [x] 2.4 Full typecheck, unit and e2e
