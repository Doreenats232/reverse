import type { PipelineDeps } from '../engine/pipeline';
import type { ProjectCtx } from '../state/ProjectContext';

/** Builds the pipeline dependency bundle from the live project context. */
export function pipelineDeps(p: ProjectCtx): PipelineDeps | null {
  if (!p.session) return null;
  return {
    session: p.session,
    state: p.state,
    bridge: p.bridge,
    log: p.log,
    progress: (label, value) => p.setBusy({ label, value }),
    updateSession: p.updateSession,
  };
}
