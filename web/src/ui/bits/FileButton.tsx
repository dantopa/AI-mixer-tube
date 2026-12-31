import type { ComponentChildren } from 'preact'

/** What the system's chooser offers. The types alone hide files on some phones, so the usual endings go too. */
const MUSIC = 'audio/*,video/mp4,.mp3,.m4a,.aac,.wav,.flac,.ogg,.opus,.oga,.webm,.mp4,.aif,.aiff'

/** The system's file chooser behind a button of ours. */
export function FileButton({ onFiles, class: cls, children }: { onFiles: (files: File[]) => void; class: string; children: ComponentChildren }) {
  return (
    <label class={cls}>
      <input
        type="file"
        multiple
        accept={MUSIC}
        class="unseen"
        onChange={(e) => {
          onFiles([...(e.currentTarget.files ?? [])])
          e.currentTarget.value = ''
        }}
      />
      {children}
    </label>
  )
}
