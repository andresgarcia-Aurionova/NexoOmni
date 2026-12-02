import type { Metadata } from 'next'
import type { ReactNode } from 'react'

// The portal token lives in the URL path: never leak it through Referer or search indexing.
export const metadata: Metadata = {
  title: 'Seguimiento de tu solicitud',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function SupportLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-muted/30 px-4 py-10">{children}</div>
}
