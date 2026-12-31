import type { Metadata } from "next";
import { buttonClass } from "@/app/_ui/button";
import { addedDay } from "@/app/_ui/files/adder";
import { iconOf } from "@/app/_ui/files/content-type";
import { Preview } from "@/app/_ui/files/preview";
import { fileSize } from "@/app/_ui/files/size";
import { Icon } from "@/app/_ui/icons";
import { ScanNote } from "@/app/_ui/uploads/scan-note";
import { inspectedFileContentPath } from "@/lib/auth/routes";
import { getInspectedFile } from "@/lib/inspection";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { NotShown, ObjectPage } from "../../view";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function InspectedFilePage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; fileId: string }>;
}) {
  const { id, inspectionId, fileId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  const found =
    inspection && (await getInspectedFile(actor, inspectionId, fileId));
  if (!found) return <NotShown inspection={inspection} {...at} />;
  const { file, preview } = found;
  const { name, size, version, scanStatus, finding } = file;
  const isReleased = scanStatus === "clean" || scanStatus === "unscanned";
  const contentPath = inspectedFileContentPath(inspectionId, fileId);

  return (
    <ObjectPage
      {...at}
      title={name}
      icon={<Icon name={iconOf(file)} className="text-muted size-4 shrink-0" />}
      action={
        isReleased && (
          <span className="flex gap-1.5">
            <a
              href={contentPath}
              download
              data-tip="Herunterladen"
              className={buttonClass("secondary", "compact")}
            >
              <Icon name="download" />
              <span className="max-md:sr-only">Herunterladen</span>
            </a>
            <CopyButton object={{ kind: "file", id: fileId, name }} />
          </span>
        )
      }
    >
      <div className="text-muted flex flex-col gap-1 text-sm">
        <p>{`${fileSize(size!)}, hinzugefügt am ${addedDay(file)}`}</p>
        <ScanNote status={scanStatus!} version={version} finding={finding} />
      </div>
      <Preview file={file} text={preview} contentPath={contentPath} />
    </ObjectPage>
  );
}
