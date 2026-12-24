import { Download, Upload } from "lucide-react";
import type { ValidationCheck } from "../domain/validation";

export function PublishStage({ checks, revision, onExport, onPublish, publishing, deliveryReady }: { checks: ValidationCheck[]; revision: number; onExport: () => void; onPublish: () => void; publishing: boolean; deliveryReady: boolean }) {
  const failed = checks.filter(check => check.status === "fail").length;
  const pending = checks.filter(check => check.status === "pending").length;
  return <>
    <div className="callout"><b>当前组件草稿 R{revision}</b><br/>{failed} 项基础检查待处理，{pending} 项能力待接入。</div>
    <p className="empty-text">当前修订通过自动制作验收后才能发布。发布包保存几何联动和尺寸试调记录；通过不表示孔径配合、紧固件选型或工程承载已验证。</p>
    <button className="primary full" onClick={onPublish} disabled={publishing || !deliveryReady}><Upload size={15}/>{publishing ? "正在发布…" : deliveryReady ? "发布组件版本" : "等待制作验收通过"}</button>
    <button className="ghost full" onClick={onExport}><Download size={15}/>导出组件草稿</button>
  </>;
}
