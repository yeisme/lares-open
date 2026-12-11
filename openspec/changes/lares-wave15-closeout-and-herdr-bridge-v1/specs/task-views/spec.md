## ADDED Requirements

### Requirement: Shared task view models and internal todo modules SHALL converge into components/tasks in Stage 1a
Shared helpers MUST be consolidated in `packages/client-core/src/todo-*.ts` (3 files). In Stage 1a (`W15B-5a`), all 23 modules from `apps/web/src/components/todo/` MUST migrate into `apps/web/src/components/tasks/` and all 15 `../todo/` imports in `components/tasks/*.tsx` MUST switch to local imports (`<= 50` paths).

#### Scenario: Zero relative ../todo/ imports remain inside components/tasks after Stage 1a
- **WHEN** Stage 1a (`W15B-5a`) completes across `packages/client-core/src` and `apps/web/src/components/tasks`
- **THEN** `rg -l "\.\./todo/" apps/web/src/components/tasks` returns empty and `bun run typecheck && bun run test:client` pass

### Requirement: External source consumers and unit tests SHALL migrate from components/todo in Stage 1b
In Stage 1b (`W15B-5b`), all 11 external source consumers and 10 unit test files MUST migrate from `components/todo` to `apps/web/src/components/tasks/` (`21 <= 50` paths) so `QuickBoard`, `TaskEditorHost`, and `BotTasksTab` share one tree.

#### Scenario: Zero remaining todo module imports outside components/todo after Stage 1b
- **WHEN** Stage 1b (`W15B-5b`) completes across `apps/web/src` and `apps/web/tests`
- **THEN** `rg -l "(\.\./todo/|components/todo)" apps/web/src apps/web/tests -g '!apps/web/src/components/todo/**'` returns empty and `bun run test:client` passes

### Requirement: Legacy components/todo tree SHALL be deleted in Stage 2
In Stage 2 (`W15B-6`), all 23 tracked files in `apps/web/src/components/todo/` MUST be physically deleted in a dedicated bounded commit (`<= 50` staged paths) with zero broken imports across the repository.

#### Scenario: Physical deletion of components/todo passes full verification
- **WHEN** Stage 2 (`W15B-6`) completes
- **THEN** `apps/web/src/components/todo/` no longer exists on disk and `bun run verify` passes
