import type { ClientModule } from 'claude-code'

// An invisible layer over a picture. It draws nothing, so the picture under it
// shows through. It tells the hooks module when the picture is clicked.
type Props = { id: string }

const ClickLayer: ClientModule<Props, true> = (props, surface) => {
  if (surface.state === undefined) {
    surface.onPointer(e => {
      if (e.type === 'up' && e.button === 'left') surface.post({ id: props.id })
    })
    surface.setState(true)
  }
  return surface.elements.Box({ width: surface.columns, height: surface.rows })
}

export default ClickLayer
