import type { ComponentType } from 'react';
import type { Project, ToolManifest } from '@/core/types';
import OverviewTool from './overview/OverviewTool';
import BasicDataTool from './basic/BasicDataTool';
import SafetyLogTool from './safetylog/SafetyLogTool';
import PenaltyTool from './penalty/PenaltyTool';
import InspectTool from './inspect/InspectTool';
import HazardTool from './hazard/HazardTool';
import BackupTool from './backup/BackupTool';

/** 前端侧的工具契约：后端 manifest 声明“有哪些工具”，这里声明“怎么渲染”。
 *  新增工具时，后端加 crate + manifest，前端在 toolComponents 里补一行即可，
 *  壳层（侧边栏、路由、标题栏）不需要任何改动。 */
export interface ToolContext {
  project: Project;
  tools: ToolManifest[];
  openTool: (id: string) => void;
  /** 切换工程后刷新外壳（标题栏、总览统计） */
  reloadBoot: () => Promise<void>;
}

export type ToolComponent = ComponentType<{ ctx: ToolContext }>;

export const toolComponents: Record<string, ToolComponent> = {
  overview: ({ ctx }) => (
    <OverviewTool project={ctx.project} tools={ctx.tools} onOpenTool={ctx.openTool} />
  ),
  'safety-log': ({ ctx }) => <SafetyLogTool projectId={ctx.project.id} />,
  penalty: ({ ctx }) => <PenaltyTool projectId={ctx.project.id} />,
  inspection: ({ ctx }) => <InspectTool projectId={ctx.project.id} />,
  hazard: ({ ctx }) => (
    <HazardTool projectId={ctx.project.id} onOpenTool={ctx.openTool} />
  ),
  basic: ({ ctx }) => (
    <BasicDataTool projectId={ctx.project.id} reloadBoot={ctx.reloadBoot} />
  ),
  backup: () => <BackupTool />,
};