import { useRef } from 'react';

export function LightboxImage({
  png,
  webp,
  alt,
  width,
  height,
  priority = false,
  caption,
  className,
}: {
  png: string;
  webp?: string;
  alt: string;
  width: number;
  height: number;
  priority?: boolean;
  caption?: string;
  className?: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const open = () => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  };

  const close = () => {
    const dlg = dialogRef.current;
    if (dlg?.open) dlg.close();
  };

  return (
    <>
      <button
        type="button"
        className={`lb-trigger${className ? ` ${className}` : ''}`}
        onClick={open}
        aria-label={`放大查看：${alt}`}
      >
        <picture>
          {webp && <source type="image/webp" srcSet={webp} />}
          <img
            src={png}
            alt={alt}
            width={width}
            height={height}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            decoding={priority ? 'sync' : 'async'}
          />
        </picture>
        {caption && <span className="lb-hint">{caption}</span>}
      </button>

      <dialog
        ref={dialogRef}
        className="lb-dialog"
        aria-label={alt}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="lb-toolbar">
          <span>{alt}</span>
          <button type="button" className="lb-close" onClick={close} aria-label="关闭预览">
            关闭 ✕
          </button>
        </div>
        <div className="lb-scroll">
          <picture>
            {webp && <source type="image/webp" srcSet={webp} />}
            <img src={png} alt={alt} width={width} height={height} />
          </picture>
        </div>
      </dialog>
    </>
  );
}
