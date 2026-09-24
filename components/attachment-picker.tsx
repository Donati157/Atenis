"use client"

import { useRef, useEffect } from "react"
import { Paperclip, Camera, ScanLine, X, FileText } from "lucide-react"
import { cn } from "@/lib/utils"

export interface Attachment {
  id: string
  file: File
  previewUrl: string
  kind: "image" | "file"
}

interface AttachmentPickerProps {
  attachments: Attachment[]
  onAttachmentsChange: (next: Attachment[]) => void
  disabled?: boolean
  accept?: string
  className?: string
}

// Só imagens e PDF são aceitos pelo modelo OpenAI como file parts.
// Docx/rtf/txt/md aqui quebram o stream com AI_UnsupportedFunctionalityError.
// Se o aluno precisar mandar texto de um docx, orientamos a colar/converter.
const DEFAULT_ACCEPT = "image/*,application/pdf"

// Whitelist client-side — sincronizado com sanitizeMessagesForOpenAI em
// app/api/chat/route.ts. Se mudar aqui, mudar lá também.
const ALLOWED_MIME_PREFIXES = ["image/"]
const ALLOWED_MIME_EXACT = new Set(["application/pdf"])

function isAllowedFile(file: File): boolean {
  const mt = file.type.toLowerCase()
  if (ALLOWED_MIME_EXACT.has(mt)) return true
  return ALLOWED_MIME_PREFIXES.some((p) => mt.startsWith(p))
}

export function AttachmentPicker({
  attachments,
  onAttachmentsChange,
  disabled,
  accept = DEFAULT_ACCEPT,
  className,
}: AttachmentPickerProps) {
  const attachInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const scanInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    return () => {
      for (const a of attachments) URL.revokeObjectURL(a.previewUrl)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return
    const additions: Attachment[] = []
    const rejected: string[] = []
    for (const file of Array.from(files)) {
      if (!isAllowedFile(file)) {
        rejected.push(file.name)
        continue
      }
      additions.push({
        id: crypto.randomUUID(),
        file,
        previewUrl: URL.createObjectURL(file),
        kind: file.type.startsWith("image/") ? "image" : "file",
      })
    }
    if (rejected.length > 0) {
      alert(
        `Este formato ainda não é suportado no chat: ${rejected.join(", ")}.\n` +
          "Aceitos: imagem (JPG, PNG, WEBP, GIF) e PDF.\n" +
          "Dica: converta o Word/documento em PDF antes de anexar.",
      )
    }
    if (additions.length > 0) onAttachmentsChange([...attachments, ...additions])
  }

  const removeAttachment = (id: string) => {
    const target = attachments.find((a) => a.id === id)
    if (target) URL.revokeObjectURL(target.previewUrl)
    onAttachmentsChange(attachments.filter((a) => a.id !== id))
  }

  return (
    <div className={cn("space-y-2", className)}>
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((a) => (
            <div key={a.id} className="relative group">
              {a.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={a.previewUrl}
                  alt={a.file.name}
                  className="h-16 w-16 rounded-lg object-cover border border-border/50"
                />
              ) : (
                <div className="h-16 w-20 rounded-lg border border-border/50 bg-card/60 flex flex-col items-center justify-center p-1">
                  <FileText className="h-5 w-5 text-muted-foreground shrink-0" />
                  <span className="text-[9px] text-muted-foreground leading-tight mt-0.5 truncate w-full text-center">
                    {a.file.name}
                  </span>
                </div>
              )}
              <button
                type="button"
                onClick={() => removeAttachment(a.id)}
                className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center shadow opacity-0 group-hover:opacity-100 transition-opacity focus:opacity-100"
                aria-label="Remover anexo"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => attachInput.current?.click()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md border border-border/60 bg-card/50 hover:bg-secondary/50 hover:border-accent/50 text-foreground/80 transition-colors disabled:opacity-50"
          title="Anexar arquivo (imagem ou PDF)"
        >
          <Paperclip className="h-3.5 w-3.5" />
          Anexar
        </button>
        <button
          type="button"
          onClick={() => cameraInput.current?.click()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md border border-border/60 bg-card/50 hover:bg-secondary/50 hover:border-accent/50 text-foreground/80 transition-colors disabled:opacity-50"
          title="Tirar foto pela câmera"
        >
          <Camera className="h-3.5 w-3.5" />
          Câmera
        </button>
        <button
          type="button"
          onClick={() => scanInput.current?.click()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md border border-border/60 bg-card/50 hover:bg-secondary/50 hover:border-accent/50 text-foreground/80 transition-colors disabled:opacity-50"
          title="Escanear documento (tira foto de alta qualidade que a IA faz OCR)"
        >
          <ScanLine className="h-3.5 w-3.5" />
          Escanear
        </button>
      </div>

      <input
        ref={attachInput}
        type="file"
        accept={accept}
        multiple
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files)
          e.target.value = ""
        }}
      />
      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files)
          e.target.value = ""
        }}
      />
      <input
        ref={scanInput}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}

/** Converts File to a base64 data URL. Use for sending to server APIs. */
export async function attachmentToDataUrl(a: Attachment): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(a.file)
  })
}

/** Converts a FileList/File[] into Attachment objects (with preview URLs). */
export function filesToAttachments(files: ArrayLike<File>): Attachment[] {
  const out: Attachment[] = []
  for (const file of Array.from(files)) {
    out.push({
      id: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      kind: file.type.startsWith("image/") ? "image" : "file",
    })
  }
  return out
}
