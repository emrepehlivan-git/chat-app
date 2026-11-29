"use client";

import { Download, FileText, ImageOff, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useObjectUrl } from "@/hooks/use-object-url";
import { downloadAttachment, isInlineImage, isInlineImageType, saveBlobUrl } from "@/lib/attachments";
import { formatBytes } from "@/lib/format";
import type { Attachment } from "@/lib/types";
import type { OutgoingAttachment } from "@/stores/chat-store";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

/** Images larger than this download only when the user asks. */
const AUTO_LOAD_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_MAX_WIDTH = 320;
const IMAGE_MAX_HEIGHT = 360;

export function MessageAttachments({ attachments }: { attachments: Attachment[] }) {
  return (
    <div className="attachments">
      {attachments.map((attachment) =>
        isInlineImage(attachment) ? (
          <ImageAttachment key={attachment.id} attachment={attachment} />
        ) : (
          <FileAttachment key={attachment.id} attachment={attachment} />
        ),
      )}
    </div>
  );
}

/** The size is known up front, so the chat does not jump while an image loads. */
function imageBox(attachment: Attachment) {
  const width = attachment.width ?? 1;
  const height = attachment.height ?? 1;
  const scale = Math.min(1, IMAGE_MAX_WIDTH / width, IMAGE_MAX_HEIGHT / height);
  return { width: Math.max(96, Math.round(width * scale)), aspectRatio: `${width} / ${height}` };
}

function ImageAttachment({ attachment }: { attachment: Attachment }) {
  const ref = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(false);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [viewing, setViewing] = useState(false);
  const url = useObjectUrl(blob);
  const retry = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };

  // Decryption is expensive: only images scrolled into view are downloaded.
  useEffect(() => {
    const element = ref.current;
    if (!element || wanted || attachment.size > AUTO_LOAD_MAX_BYTES) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setWanted(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [attachment.size, wanted]);

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    downloadAttachment(attachment, controller.signal)
      .then(setBlob)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attachment, wanted, attempt]);

  return (
    <div className="attachment-image" ref={ref} style={imageBox(attachment)}>
      {url && !failed ? (
        <button
          type="button"
          className="attachment-image__open"
          aria-label={t.attachments.enlarge(attachment.name)}
          onClick={() => setViewing(true)}
        >
          {/* Decrypted content lives at a blob URL; next/image cannot handle it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={attachment.name} onError={() => setFailed(true)} />
        </button>
      ) : failed ? (
        <button type="button" className="attachment-image__state" onClick={retry}>
          <ImageOff size={20} aria-hidden="true" />
          {t.attachments.imageFailed}
        </button>
      ) : wanted ? (
        <span className="attachment-image__state" role="status">
          {t.attachments.loading}
        </span>
      ) : attachment.size > AUTO_LOAD_MAX_BYTES ? (
        <button type="button" className="attachment-image__state" onClick={() => setWanted(true)}>
          <Download size={20} aria-hidden="true" />
          {t.attachments.downloadImageSized(formatBytes(attachment.size))}
        </button>
      ) : null}

      {viewing && url && !failed && (
        <ModalDialog open onClose={() => setViewing(false)} labelledBy={`image-${attachment.id}`} className="lightbox">
          <div className="lightbox__bar">
            <span className="truncate" id={`image-${attachment.id}`}>
              {attachment.name}
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t.attachments.downloadImage}
              onClick={() => saveBlobUrl(url, attachment.name)}
            >
              <Download size={20} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" aria-label={t.attachments.close} onClick={() => setViewing(false)}>
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="lightbox__image" src={url} alt={attachment.name} />
        </ModalDialog>
      )}
    </div>
  );
}

function FileAttachment({ attachment }: { attachment: Attachment }) {
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");

  const download = useCallback(async () => {
    setStatus("loading");
    try {
      const url = URL.createObjectURL(await downloadAttachment(attachment));
      saveBlobUrl(url, attachment.name);
      // Revoking the URL before the download starts would leave the browser without the file.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus("idle");
    } catch {
      setStatus("failed");
    }
  }, [attachment]);

  return (
    <button
      type="button"
      className="attachment-file"
      disabled={status === "loading"}
      aria-label={t.attachments.download(attachment.name)}
      onClick={download}
    >
      <FileText size={20} aria-hidden="true" />
      <span className="attachment-file__text">
        <span className="truncate">{attachment.name}</span>
        <span className={`small ${status === "failed" ? "msg__failed" : "muted"}`}>
          {status === "loading"
            ? t.attachments.downloading
            : status === "failed"
              ? t.attachments.downloadFailed
              : formatBytes(attachment.size)}
        </span>
      </span>
      <Download size={18} aria-hidden="true" />
    </button>
  );
}

/** Small preview of attachments in the composer and of those being sent. */
export function AttachmentChip({ attachment, onRemove }: { attachment: OutgoingAttachment; onRemove?: () => void }) {
  const previewable = attachment instanceof File && isInlineImageType(attachment.type);
  const url = useObjectUrl(previewable ? attachment : null);
  return (
    <div className="attachment-chip">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="attachment-chip__thumb" src={url} alt="" />
      ) : (
        <FileText size={18} aria-hidden="true" />
      )}
      <span className="attachment-chip__text">
        <span className="truncate">{attachment.name}</span>
        <span className="muted small">{formatBytes(attachment.size)}</span>
      </span>
      {onRemove && (
        <button
          type="button"
          className="icon-btn attachment-chip__remove"
          aria-label={t.attachments.remove(attachment.name)}
          onClick={onRemove}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
