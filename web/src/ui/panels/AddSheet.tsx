import type { Booth } from '../../app/booth.ts'
import { take } from '../App.tsx'
import { FileButton } from '../bits/FileButton.tsx'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { close } from '../sheets.ts'

export function AddSheet({ booth }: { booth: Booth }) {
  return (
    <Sheet title="Sumar temas" onClose={close} wide>
      <FileButton
        class="big"
        onFiles={(f) => {
          void take(booth, f)
          close()
        }}
      >
        <Icon name="folder" /> Elegir de este aparato
      </FileButton>
    </Sheet>
  )
}
