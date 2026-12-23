import { useState, type ReactNode } from 'react'

interface SearchIconProps {
  src: string
  fallbackSrc?: string
  alt?: string
  className: string
  fallback?: ReactNode
  onError?: () => void
}

// A change of source gets a fresh image and failure state. A late type icon
// must not hide an already loaded exact icon or retry a failed one.
export function SearchIcon({ src, fallbackSrc, fallback = null, ...props }: SearchIconProps) {
  const source = src || fallbackSrc
  if (!source) return fallback
  return (
    <IconImage
      key={source}
      src={source}
      fallbackSrc={fallbackSrc === source ? undefined : fallbackSrc}
      fallback={fallback}
      {...props}
    />
  )
}

function IconImage({ src, fallbackSrc, fallback, alt = '', className, onError }: SearchIconProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  if (status === 'failed') {
    return fallbackSrc ? (
      <IconImage
        key={fallbackSrc}
        src={fallbackSrc}
        alt={alt}
        className={className}
        fallback={fallback}
      />
    ) : (
      fallback
    )
  }
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      className={status === 'ready' ? className : className + ' invisible'}
      onLoad={() => setStatus('ready')}
      onError={() => {
        setStatus('failed')
        onError?.()
      }}
    />
  )
}
