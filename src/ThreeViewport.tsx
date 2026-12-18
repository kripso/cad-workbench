import { useEffect, useRef, useState } from 'react'
import { EyeOff, RotateCcw } from 'lucide-react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import { loadCompactBodies, loadPreviewMeshes, type PreviewQuality } from './previewMeshes'

export type CameraView = 'iso' | 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right'
export type SelectionMode = 'body' | 'face' | 'move'
export type SurfaceFinish = 'smooth' | 'pebbled' | 'cork'

export interface GeometrySelection {
  featureId: string
  faceId: string | null
}

export interface ViewportContext extends GeometrySelection {
  selections: GeometrySelection[]
  x: number
  y: number
}

export interface PreviewFeature {
  bounds: { min: number[]; max: number[] }
  id: string
  name: string
  kind: string
  color: string
  opacity?: number
  finish?: SurfaceFinish
  mesh: string
}

export interface FaceEdge {
  id: string
  index: number
  length: number
  curveType: string
  points: number[][]
}

export interface PinnedDimension {
  faceId: string
  edgeId: string
  targetLength: string
}

export interface PreviewFace {
  id: string
  featureId: string
  index: number
  name: string
  surfaceType: string
  color: string
  opacity?: number
  finish?: SurfaceFinish
  area: number
  edges?: FaceEdge[]
  bounds: { min: number[]; max: number[]; size: number[] }
  mesh: string
}

export interface ModelAppearance {
  bodies: Record<string, string>
  faces: Record<string, string>
}

interface ThreeViewportProps {
  visible: boolean
  hiddenBodies: ReadonlySet<string>
  features: PreviewFeature[]
  faces: PreviewFace[]
  revision: string
  compactModel?: string
  previewQuality: PreviewQuality
  appearance: ModelAppearance
  selectedFeatureId: string | null
  selectedFaceId: string | null
  selectedItems: GeometrySelection[]
  selectionMode: SelectionMode
  fitRequest: number
  cameraView: CameraView
  showGrid: boolean
  onFinishMove: () => void
  onHideBody: (id: string) => void
  onSelect: (featureId: string | null, faceId: string | null) => void
  onContextMenu: (selection: ViewportContext, additive: boolean) => void
  pinnedDimensions: PinnedDimension[]
  onToggleDimension: (faceId: string, edgeId: string) => void
}

export function ThreeViewport({ onFinishMove, visible, onHideBody, hiddenBodies, features, faces, revision, compactModel, previewQuality, selectedFeatureId, selectedFaceId, selectedItems, selectionMode, fitRequest, cameraView, showGrid, appearance, onSelect, onContextMenu, pinnedDimensions, onToggleDimension }: ThreeViewportProps) {
  const requestRenderRef = useRef<(() => void) | null>(null)
  const visibleRef = useRef(visible)
  // Only the viewport owns these translations. Model coordinates remain unchanged.
  const offsets = useRef(new Map<string, THREE.Vector3>())
  const [movedRevision, setMovedRevision] = useState<string | null>(null)
  const moving = selectionMode === 'move'
  const faceMode = selectionMode === 'face'
  const [facePreview, setFacePreview] = useState<{ revision: string; failed: boolean } | null>(null)
  const faceReady = facePreview?.revision === revision && !facePreview.failed
  const [loadedQuality, setLoadedQuality] = useState<PreviewQuality | null>(null)
  const previewReady = loadedQuality !== null
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewAttempt, retryPreview] = useState(0)
  const bodyButton = useRef<HTMLButtonElement>(null)
  const selectedBody = features.find(feature => feature.id === selectedFeatureId && !hiddenBodies.has(feature.id))
  const selectedBounds = useRef<THREE.Box3 | null>(null)
  useEffect(() => {
    selectedBounds.current = selectedBody ? new THREE.Box3(
      new THREE.Vector3().fromArray(selectedBody.bounds.min),
      new THREE.Vector3().fromArray(selectedBody.bounds.max),
    ) : null
  }, [selectedBody])
  const dimensionGroupRef = useRef<THREE.Group | null>(null)
  const onToggleDimensionRef = useRef(onToggleDimension)
  useEffect(() => { onToggleDimensionRef.current = onToggleDimension }, [onToggleDimension])
  const hostRef = useRef<HTMLDivElement>(null)
  const onSelectRef = useRef(onSelect)
  const onContextMenuRef = useRef(onContextMenu)
  const revisionRef = useRef(revision)
  const selectionModeRef = useRef(selectionMode)
  const selectedItemsRef = useRef(selectedItems)
  const hiddenRef = useRef(hiddenBodies)
  const modelGroupRef = useRef<THREE.Group | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const outlineRef = useRef<THREE.Box3Helper[]>([])
  const appearanceRef = useRef(appearance)
  const useFaceMeshes = faces.length > 0 && (faceMode || selectedItems.some((item) => item.faceId)
    || faces.some((face) => Boolean(appearance.faces[face.id])))
  useEffect(() => { appearanceRef.current = appearance }, [appearance])
  const bodyQuality = useFaceMeshes ? 'full' : previewQuality
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const gridRef = useRef<THREE.GridHelper | null>(null)
  const viewRef = useRef<CameraView>(cameraView)
  const cameraFitKeyRef = useRef('')
  const dragRef = useRef<{
    pointer: number; id: string; plane: THREE.Plane; start: THREE.Vector3; origin: THREE.Vector3
  } | null>(null)
  const pointerStartRef = useRef<{ x: number; y: number; button: number; pointerType: string } | null>(null)
  const pointerDraggedRef = useRef(false)
  const longPressTimerRef = useRef<number | null>(null)
  const deferredContextTimerRef = useRef<number | null>(null)
  const pendingLongPressRef = useRef<ViewportContext | null>(null)
  const longPressTriggeredRef = useRef(false)
  const suppressTouchContextMenuUntilRef = useRef(0)

  function placePart(id: string, position: THREE.Vector3) {
    const delta = position.clone().sub(offsets.current.get(id) ?? new THREE.Vector3())
    if (position.lengthSq() < 1e-12) offsets.current.delete(id)
    else offsets.current.set(id, position)
    for (const mesh of modelGroupRef.current?.children ?? []) {
      if (mesh.userData.featureId === id) mesh.position.copy(position)
    }
    for (const edge of dimensionGroupRef.current?.children ?? []) {
      if (edge.userData.featureId === id) edge.position.add(delta)
    }
    for (const outline of outlineRef.current) {
      if (outline.userData.featureId === id) outline.box.translate(delta)
    }
    requestRenderRef.current?.()
  }

  function resetParts() {
    dragRef.current = null
    for (const id of offsets.current.keys()) placePart(id, new THREE.Vector3())
    setMovedRevision(null)
    fitVisible()
  }

  useEffect(() => {
    revisionRef.current = revision
    offsets.current.clear()
    dragRef.current = null
  }, [revision])

  useEffect(() => {
    onSelectRef.current = onSelect
  }, [onSelect])

  useEffect(() => {
    onContextMenuRef.current = onContextMenu
  }, [onContextMenu])

  useEffect(() => {
    selectionModeRef.current = selectionMode
    const drag = dragRef.current
    if (drag && (!visible || selectionMode !== 'move')) {
      dragRef.current = null
      placePart(drag.id, drag.origin)
    }
  }, [selectionMode, visible])

  useEffect(() => {
    selectedItemsRef.current = selectedItems
  }, [selectedItems])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#11191b')
    sceneRef.current = scene
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 2000)
    camera.up.set(0, 0, 1)
    camera.position.set(115, -135, 95)
    cameraRef.current = camera

    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.12
    host.appendChild(renderer.domElement)
    const labels = new CSS2DRenderer()
    labels.domElement.className = 'dimension-label-layer'
    labels.setSize(host.clientWidth, host.clientHeight)
    host.appendChild(labels.domElement)
    const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    leaders.classList.add('dimension-leaders')
    host.appendChild(leaders)
    const dimensionGroup = new THREE.Group()
    scene.add(dimensionGroup)
    dimensionGroupRef.current = dimensionGroup

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 0, 20)
    controls.enableDamping = true
    controls.dampingFactor = 0.18
    controls.minDistance = 3
    controls.maxDistance = 3000
    controls.minPolarAngle = 0.001
    controls.maxPolarAngle = Math.PI - 0.001
    controls.enablePan = true
    controls.screenSpacePanning = true
    controlsRef.current = controls

    const grid = new THREE.GridHelper(400, 40, '#607278', '#29383b')
    grid.rotation.x = Math.PI / 2
    grid.position.z = -0.04
    const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material]
    for (const material of gridMaterials) {
      material.transparent = true
      material.opacity = 0.42
      material.depthWrite = false
    }
    gridRef.current = grid
    scene.add(grid)

    const axes = new THREE.AxesHelper(18)
    axes.position.set(-48, -38, 0.025)
    scene.add(axes)

    scene.add(new THREE.HemisphereLight('#dce8e5', '#242d32', 2.05))
    const key = new THREE.DirectionalLight('#ffe1bc', 3.15)
    key.position.set(95, -115, 150)
    scene.add(key)
    const fill = new THREE.DirectionalLight('#a9d5df', 1.1)
    fill.position.set(-110, 95, 90)
    scene.add(fill)

    const modelGroup = new THREE.Group()
    modelGroup.name = 'CAD model'
    modelGroupRef.current = modelGroup
    scene.add(modelGroup)

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const setRay = (event: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      camera.updateMatrixWorld()
      raycaster.setFromCamera(pointer, camera)
    }
    const pick = (event: MouseEvent) => {
      if (selectionModeRef.current === 'face' && modelGroup.userData.faceRevision !== revisionRef.current) return null
      setRay(event)
      modelGroup.updateMatrixWorld(true)
      const hit = raycaster.intersectObjects(modelGroup.children.filter(mesh => mesh.visible), false)[0]
      if (!hit) return null
      const featureId = String(hit.object.userData.featureId)
      const faceId = selectionModeRef.current === 'face' ? hit.object.userData.faceId as string | null : null
      if (selectionModeRef.current === 'face' && !faceId) return null
      return { featureId, faceId, point: hit.point }
    }

    // Capture part drags before OrbitControls. Empty space keeps its usual orbit gesture.
    const startDrag = (event: PointerEvent) => {
      if (selectionModeRef.current !== 'move' || event.button !== 0) return
      if (dragRef.current) {
        event.stopImmediatePropagation()
        return
      }
      if (!event.isPrimary) return
      const hit = pick(event)
      if (!hit) return
      event.stopImmediatePropagation()
      renderer.domElement.setPointerCapture(event.pointerId)
      pointerDraggedRef.current = true
      dragRef.current = {
        pointer: event.pointerId, id: hit.featureId,
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), hit.point),
        start: hit.point, origin: offsets.current.get(hit.featureId)?.clone() ?? new THREE.Vector3(),
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      pointerStartRef.current = { x: event.clientX, y: event.clientY, button: event.button, pointerType: event.pointerType }
      pointerDraggedRef.current = false
      longPressTriggeredRef.current = false
      pendingLongPressRef.current = null
      suppressTouchContextMenuUntilRef.current = 0
      if (event.pointerType === 'touch' && event.button === 0) {
        longPressTimerRef.current = window.setTimeout(() => {
          if (pointerDraggedRef.current || !pointerStartRef.current) return
          const hit = pick(new MouseEvent('click', { clientX: event.clientX, clientY: event.clientY }))
          if (!hit) return
          longPressTriggeredRef.current = true
          suppressTouchContextMenuUntilRef.current = Date.now() + 1500
          pendingLongPressRef.current = {
            ...hit,
            selections: [...selectedItemsRef.current, hit],
            x: event.clientX,
            y: event.clientY,
          }
        }, 520)
      }
    }
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (drag?.pointer === event.pointerId) {
        setRay(event)
        const point = raycaster.ray.intersectPlane(drag.plane, new THREE.Vector3())
        if (point) placePart(drag.id, point.sub(drag.start).add(drag.origin))
        return
      }
      const start = pointerStartRef.current
      if (!start) return
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
        pointerDraggedRef.current = true
        if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
        pendingLongPressRef.current = null
      }
    }
    const endDrag = (event: PointerEvent) => {
      const drag = dragRef.current
      if (drag?.pointer !== event.pointerId) return
      event.stopImmediatePropagation()
      dragRef.current = null
      if (event.type !== 'pointerup') placePart(drag.id, drag.origin)
      setMovedRevision(offsets.current.size ? revisionRef.current : null)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
      const pending = pendingLongPressRef.current
      if (!pending) return
      event.preventDefault()
      pendingLongPressRef.current = null
      pointerStartRef.current = null
      if (deferredContextTimerRef.current !== null) window.clearTimeout(deferredContextTimerRef.current)
      deferredContextTimerRef.current = window.setTimeout(() => {
        onContextMenuRef.current(pending, true)
        deferredContextTimerRef.current = null
      }, 120)
    }
    const onCanvasClick = (event: MouseEvent) => {
      if (event.button !== 0) return
      if (longPressTriggeredRef.current) {
        longPressTriggeredRef.current = false
        pointerStartRef.current = null
        return
      }
      if (pointerDraggedRef.current) {
        pointerDraggedRef.current = false
        pointerStartRef.current = null
        return
      }
      if (selectionModeRef.current === 'move') return
      const hit = pick(event)
      if (hit) onSelectRef.current(hit.featureId, hit.faceId)
      pointerStartRef.current = null
    }
    const onCanvasContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      if (pointerStartRef.current?.pointerType === 'touch' || Date.now() < suppressTouchContextMenuUntilRef.current || longPressTriggeredRef.current) return
      if (pointerDraggedRef.current) {
        pointerDraggedRef.current = false
        pointerStartRef.current = null
        return
      }
      const hit = pick(event)
      if (hit) {
        onContextMenuRef.current({
          ...hit,
          selections: [...selectedItemsRef.current, hit],
          x: event.clientX,
          y: event.clientY,
        }, event.shiftKey)
      }
      pointerStartRef.current = null
    }
    renderer.domElement.addEventListener('pointerdown', startDrag, true)
    renderer.domElement.addEventListener('pointerup', endDrag, true)
    renderer.domElement.addEventListener('pointercancel', endDrag, true)
    renderer.domElement.addEventListener('lostpointercapture', endDrag)
    renderer.domElement.addEventListener('pointerdown', onPointerDown)
    renderer.domElement.addEventListener('pointermove', onPointerMove)
    renderer.domElement.addEventListener('pointerup', onPointerUp)
    renderer.domElement.addEventListener('pointercancel', onPointerUp)
    renderer.domElement.addEventListener('click', onCanvasClick)
    renderer.domElement.addEventListener('contextmenu', onCanvasContextMenu)

    const resizeObserver = new ResizeObserver(() => {
      const width = host.clientWidth
      const height = host.clientHeight
      if (!width || !height) return
      // Fit against the narrower dimension on a folded phone.
      const priorScale = Math.min(1, camera.aspect)
      camera.aspect = width / height
      const scale = priorScale / Math.min(1, camera.aspect)
      if (cameraFitKeyRef.current && scale !== 1) {
        camera.position.sub(controls.target).multiplyScalar(scale).add(controls.target)
        controls.update()
      }
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
      labels.setSize(width, height)
      requestRender()
    })
    resizeObserver.observe(host)

    const projection = new THREE.Matrix4()
    const projected = new THREE.Box3()
    let frame: number | null = null
    function requestRender() {
      if (frame === null && visibleRef.current && !document.hidden) {
        frame = window.requestAnimationFrame(render)
      }
    }

    let lastLeaders = ''
    const render = () => {
      // Clear first so a damping change during update can queue the next
      // frame. Once the camera settles, no further frames are requested.
      frame = null
      if (!visibleRef.current || document.hidden) return
      if (!dragRef.current) controls.update()
      renderer.render(scene, camera)
      labels.render(scene, camera)
      const placed: Array<{ x: number; y: number; width: number; height: number }> = []
      // Project the whole body even in Face mode. Reserve the button's
      // rectangle before laying out edge dimensions around the selection.
      const button = bodyButton.current
      if (button && selectedBounds.current) {
        projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        projected.copy(selectedBounds.current)
        const offset = offsets.current.get(button.dataset.body!)
        if (offset) projected.translate(offset)
        projected.applyMatrix4(projection)
        const w = host.clientWidth, h = host.clientHeight
        const size = button.offsetWidth
        const left = (projected.min.x + 1) * w / 2
        const right = (projected.max.x + 1) * w / 2
        const top = (1 - projected.max.y) * h / 2
        const bottom = (1 - projected.min.y) * h / 2
        // Prefer the outer edge so the button doesn't cover a neighbouring body.
        const useLeft = left >= size + 16 && (left + right < w || w - right < size + 16)
        const outside = useLeft ? left - size - 8 : right + 8
        const x = Math.max(8, Math.min(w - size - 8, outside))
        const y = Math.max(8, Math.min(h - size - 60, (top + bottom - size) / 2))
        button.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
        placed.push({ x, y, width: size, height: size })
      }
      const paths: string[] = []
      for (const object of dimensionGroup.children) {
        if (!(object instanceof CSS2DObject)) continue
        const anchor = object.getWorldPosition(new THREE.Vector3()).project(camera)
        if (anchor.z < -1 || anchor.z > 1) continue
        const x = (anchor.x + 1) * host.clientWidth / 2
        const y = (1 - anchor.y) * host.clientHeight / 2
        const width = object.element.offsetWidth
        const height = object.element.offsetHeight
        let offset = [0, -18]
        for (const candidate of [[0, -18], [0, 18], [0, -44], [0, 44], [-80, -18], [80, -18], [-80, 18], [80, 18], [0, -70], [0, 70]]) {
          const box = { x: x + candidate[0] - width / 2, y: y + candidate[1] - height / 2, width, height }
          if (box.x < 0 || box.y < 0 || box.x + width > host.clientWidth || box.y + height > host.clientHeight) continue
          if (placed.some((other) => box.x < other.x + other.width + 5 && box.x + width + 5 > other.x && box.y < other.y + other.height + 5 && box.y + height + 5 > other.y)) continue
          offset = candidate
          break
        }
        object.element.style.marginLeft = `${offset[0]}px`
        object.element.style.marginTop = `${offset[1]}px`
        placed.push({ x: x + offset[0] - width / 2, y: y + offset[1] - height / 2, width, height })
        paths.push(`<path d="M ${x} ${y} L ${x + offset[0]} ${y + offset[1]}" />`)
      }
      const nextLeaders = paths.join('')
      if (nextLeaders !== lastLeaders) {
        leaders.innerHTML = nextLeaders
        lastLeaders = nextLeaders
      }
    }
    requestRenderRef.current = requestRender
    controls.addEventListener('change', requestRender)
    document.addEventListener('visibilitychange', requestRender)
    window.addEventListener('pageshow', requestRender)
    renderer.domElement.addEventListener('webglcontextrestored', requestRender)
    requestRender()

    return () => {
      requestRenderRef.current = null
      controls.removeEventListener('change', requestRender)
      document.removeEventListener('visibilitychange', requestRender)
      window.removeEventListener('pageshow', requestRender)
      renderer.domElement.removeEventListener('webglcontextrestored', requestRender)
      if (frame !== null) window.cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      renderer.domElement.removeEventListener('pointerdown', startDrag, true)
      renderer.domElement.removeEventListener('pointerup', endDrag, true)
      renderer.domElement.removeEventListener('pointercancel', endDrag, true)
      renderer.domElement.removeEventListener('lostpointercapture', endDrag)
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointermove', onPointerMove)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      renderer.domElement.removeEventListener('pointercancel', onPointerUp)
      renderer.domElement.removeEventListener('click', onCanvasClick)
      renderer.domElement.removeEventListener('contextmenu', onCanvasContextMenu)
      controls.dispose()
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current)
      if (deferredContextTimerRef.current !== null) window.clearTimeout(deferredContextTimerRef.current)
      longPressTimerRef.current = null
      deferredContextTimerRef.current = null
      pendingLongPressRef.current = null
      grid.dispose()
      axes.dispose()
      renderer.dispose()
      host.removeChild(renderer.domElement)
      host.removeChild(labels.domElement)
      host.removeChild(leaders)
      clearDimensions(dimensionGroup)
      dimensionGroupRef.current = null
      clearOutline(scene, outlineRef)
      clearGroup(modelGroup)
      modelGroupRef.current = null
      sceneRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      gridRef.current = null
    }
  }, [])

  useEffect(() => {
    const download = new AbortController()
    const group = modelGroupRef.current
    if (!group) return
    const items: Array<{ featureId: string; faceId: string | null; name: string; surfaceType: string; color: string; opacity: number; finish: SurfaceFinish; mesh: string }> = !useFaceMeshes
      ? features.map((feature) => ({
        featureId: feature.id,
        faceId: null,
        name: feature.name,
        surfaceType: feature.kind,
        color: feature.color,
        opacity: feature.opacity ?? 1,
        finish: feature.finish ?? 'smooth',
        mesh: feature.mesh,
      }))
      : faces.map((face) => ({
        featureId: face.featureId,
        faceId: face.id,
        name: face.name,
        surfaceType: face.surfaceType,
        color: face.color,
        opacity: face.opacity ?? 1,
        finish: face.finish ?? 'smooth',
        mesh: face.mesh,
      }))
    if (items.length === 0) {
      clearGroup(group)
      requestRenderRef.current?.()
      return
    }

    const loader = new STLLoader()
    const loadItems = async () => {
      const compact = compactModel && !useFaceMeshes
        ? await loadCompactBodies(compactModel, revision, items.length, bodyQuality, download.signal) : null
      const buffers = compact ? null : await loadPreviewMeshes(items, revision, useFaceMeshes, download.signal)
      if (download.signal.aborted) return
      const meshes: THREE.Mesh[] = []
      try {
        items.forEach((item, index) => {
          let geometry
          if (compact) {
            geometry = new THREE.BufferGeometry()
            geometry.setAttribute('position', new THREE.BufferAttribute(compact[index].positions, 3))
            geometry.setIndex(new THREE.BufferAttribute(compact[index].indices, 1))
            const smoothed = toCreasedNormals(geometry, THREE.MathUtils.degToRad(25))
            geometry.dispose()
            geometry = smoothed
          } else {
            geometry = loader.parse(buffers![index])
            geometry.computeVertexNormals()
          }
          const opacity = item.opacity
          const material = new THREE.MeshStandardMaterial({
            color: (item.faceId ? appearanceRef.current.faces[item.faceId] : undefined) ?? appearanceRef.current.bodies[item.featureId] ?? item.color,
            opacity,
            transparent: opacity < 1,
            depthWrite: opacity >= 1,
            metalness: 0.28,
            roughness: 0.4,
            emissive: new THREE.Color('#000000'),
            side: useFaceMeshes ? THREE.DoubleSide : THREE.FrontSide,
          })
          applySurfaceFinish(material, item.finish)
          const mesh = new THREE.Mesh(geometry, material)
          mesh.name = item.name
          mesh.userData.featureId = item.featureId
          mesh.userData.faceId = item.faceId
          mesh.userData.sourceColor = item.color
          mesh.userData.baseColor = material.color.clone()
          const isSelected = selectedItemsRef.current.some((selection) => selection.featureId === item.featureId && (!selection.faceId || selection.faceId === item.faceId))
          const isFaceSelected = Boolean(item.faceId) && selectedItemsRef.current.some((selection) => selection.faceId === item.faceId)
          const hasOtherFaceSelection = selectedItemsRef.current.some((selection) => selection.faceId) && !isSelected
          updateHighlight(mesh, isSelected, isFaceSelected, hasOtherFaceSelection)
          meshes.push(mesh)
        })
      } catch (error) {
        meshes.forEach(disposeMesh)
        throw error
      }
      clearGroup(group)
      for (const mesh of meshes) {
        const offset = offsets.current.get(mesh.userData.featureId)
        if (offset) mesh.position.copy(offset)
        mesh.visible = !hiddenRef.current.has(mesh.userData.featureId)
        group.add(mesh)
      }

      setLoadedQuality(bodyQuality)
      setPreviewFailed(false)
      group.userData.faceRevision = useFaceMeshes ? revision : null
      setFacePreview(useFaceMeshes ? { revision, failed: false } : null)
      const fitKey = `${revision}:${features[0]?.mesh ?? ''}`
      if (cameraFitKeyRef.current !== fitKey) {
        cameraFitKeyRef.current = fitKey
        fitVisible()
      }
      requestRenderRef.current?.()
    }
    void loadItems().catch((error: unknown) => {
      if (download.signal.aborted) return
      download.abort()
      if (useFaceMeshes) setFacePreview({ revision, failed: true })
      else setPreviewFailed(true)
      console.error('Could not load the CAD preview', error)
    })

    return () => download.abort()
  }, [features, faces, revision, compactModel, bodyQuality, useFaceMeshes, previewAttempt])

  // Keep the loaded meshes and the current orbit while changing visibility.
  useEffect(() => {
    hiddenRef.current = hiddenBodies
    modelGroupRef.current?.children.forEach(mesh => {
      mesh.visible = !hiddenBodies.has(mesh.userData.featureId)
    })
  }, [hiddenBodies])

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid
  }, [showGrid])

  function fitVisible() {
    const camera = cameraRef.current
    const controls = controlsRef.current
    const group = modelGroupRef.current
    if (!camera || !controls || !group) return
    const bounds = new THREE.Box3()
    for (const object of group.children) {
      if (object.visible) bounds.expandByObject(object)
    }
    if (bounds.isEmpty()) return
    const center = bounds.getCenter(new THREE.Vector3())
    const diagonal = Math.max(bounds.getSize(new THREE.Vector3()).length(), 1)
    camera.far = Math.max(2000, diagonal * 20)
    camera.updateProjectionMatrix()
    controls.maxDistance = camera.far * 0.8
    controls.target.copy(center)
    positionCamera(camera, center, diagonal * 1.5 / Math.min(1, camera.aspect), viewRef.current)
    camera.lookAt(center)
    controls.update()
  }

  useEffect(() => {
    viewRef.current = cameraView
    fitVisible()
  }, [cameraView, fitRequest])

  useEffect(() => {
    if (!modelGroupRef.current) return
    modelGroupRef.current.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      const color = (object.userData.faceId ? appearance.faces[object.userData.faceId] : undefined) ?? appearance.bodies[object.userData.featureId] ?? object.userData.sourceColor
      object.userData.baseColor = new THREE.Color(color)
      const isSelected = selectedItems.some((selection) => selection.featureId === object.userData.featureId
        && (!selection.faceId || selection.faceId === object.userData.faceId))
      const isFaceSelected = Boolean(object.userData.faceId)
        && selectedItems.some((selection) => selection.faceId === object.userData.faceId)
      const hasOtherFaceSelection = selectedItems.some((selection) => selection.faceId) && !isSelected
      updateHighlight(object, isSelected, isFaceSelected, hasOtherFaceSelection)
    })
    clearOutline(sceneRef.current, outlineRef)
    if (sceneRef.current) {
      const bodyIds = new Set(selectedItems.filter((selection) => !selection.faceId).map((selection) => selection.featureId))
      for (const bodyId of bodyIds) {
        // The previous revision's meshes may still be on screen during loading.
        const feature = features.find(item => item.id === bodyId)
        if (!feature || hiddenBodies.has(bodyId)) continue
        const bounds = new THREE.Box3(
          new THREE.Vector3().fromArray(feature.bounds.min),
          new THREE.Vector3().fromArray(feature.bounds.max),
        )
        const offset = offsets.current.get(bodyId)
        if (offset) bounds.translate(offset)
        const outline = new THREE.Box3Helper(bounds, '#8dd9bd')
        outline.userData.featureId = bodyId
        const outlineMaterial = outline.material as THREE.LineBasicMaterial
        outlineMaterial.depthTest = false
        outline.renderOrder = 10
        sceneRef.current.add(outline)
        outlineRef.current.push(outline)
      }
    }
    requestRenderRef.current?.()
  }, [selectedFeatureId, selectedFaceId, selectedItems, appearance, features, hiddenBodies])

  useEffect(() => {
    const group = dimensionGroupRef.current
    if (!group) return
    clearDimensions(group)
    const selectedFaces = new Set(selectedItems.flatMap((selection) => selection.faceId ? [selection.faceId] : []))
    for (const face of faces) {
      if (hiddenBodies.has(face.featureId)) continue
      for (const edge of face.edges ?? []) {
        const pin = pinnedDimensions.find((item) => item.faceId === face.id && item.edgeId === edge.id)
        if (!selectedFaces.has(face.id) && !pin) continue
        const points = edge.points.map((point) => new THREE.Vector3(...point as [number, number, number]))
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: pin ? '#8ed9bd' : '#ffd38b', depthTest: false }))
        const offset = offsets.current.get(face.featureId)
        line.userData.featureId = face.featureId
        if (offset) line.position.copy(offset)
        line.renderOrder = 12
        group.add(line)
        const button = document.createElement('button')
        button.type = 'button'
        button.className = `edge-dimension${pin ? ' pinned' : ''}`
        button.textContent = `${pin ? '● ' : ''}E${edge.index} · ${edge.length.toFixed(1)} mm${pin?.targetLength ? ` → ${pin.targetLength}` : ''}`
        button.title = `${face.name} · Edge ${edge.index} · ${edge.curveType} · ${edge.length.toFixed(3)} mm. Click to ${pin ? 'unpin' : 'pin'}.`
        button.setAttribute('aria-label', `${pin ? 'Unpin' : 'Pin'} ${face.name} edge ${edge.index}, ${edge.length.toFixed(1)} millimetres`)
        button.setAttribute('aria-pressed', String(Boolean(pin)))
        button.addEventListener('pointerdown', (event) => event.stopPropagation())
        button.addEventListener('click', (event) => {
          event.stopPropagation()
          onToggleDimensionRef.current(face.id, edge.id)
        })
        const label = new CSS2DObject(button)
        const midpoint = new THREE.CatmullRomCurve3(points).getPoint(0.5)
        label.userData.featureId = face.featureId
        label.position.copy(midpoint)
        if (offset) label.position.add(offset)
        group.add(label)
      }
    }
    return () => clearDimensions(group)
  }, [faces, selectedItems, pinnedDimensions, hiddenBodies])

  // Invalidate only for scene changes, never for chat or catalog polling.
  useEffect(() => {
    visibleRef.current = visible
    requestRenderRef.current?.()
  }, [visible, moving, showGrid, hiddenBodies, selectedBody, selectedItems, pinnedDimensions, appearance, cameraView, fitRequest])

  return <>
    <div className={moving ? 'viewport-canvas moving' : 'viewport-canvas'} ref={hostRef} data-preview-ready={previewReady || undefined} data-quality={loadedQuality ?? undefined} aria-label="Interactive BREP CAD preview">
      {!moving && selectedBody && <button data-body={selectedBody.id} ref={bodyButton} type="button" className="body-eye"
        aria-label={`Hide ${selectedBody.name}`} title={`Hide ${selectedBody.name}`}
        onClick={() => onHideBody(selectedBody.id)}><EyeOff size={19}/></button>}
    </div>
    {(useFaceMeshes ? !faceReady : loadedQuality !== bodyQuality || previewFailed) && <div className="face-preview-status" role="status">
      {useFaceMeshes ? (facePreview?.revision === revision && facePreview.failed ? 'Could not load faces.' : 'Loading faces…')
        : previewFailed ? 'Could not load the 3D preview.' : 'Loading 3D preview…'}
      {(useFaceMeshes ? facePreview?.revision === revision && facePreview.failed : previewFailed) && <button type="button" onClick={() => {
        setPreviewFailed(false)
        setFacePreview(null)
        retryPreview(attempt => attempt + 1)
      }}>Retry</button>}
    </div>}
    {(moving || movedRevision === revision) && <div className={moving ? 'move-bar' : 'move-bar compact'}>
      {moving && <span>Drag a part · View only</span>}
      {movedRevision === revision && <button type="button" onClick={resetParts} aria-label="Reset part positions">
        <RotateCcw size={16}/>{moving ? 'Reset' : 'Reset parts'}
      </button>}
      {moving && <button type="button" className="move-done" onClick={onFinishMove}>Done</button>}
    </div>}
  </>
}

function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child)
    if (child instanceof THREE.Mesh) disposeMesh(child)
  }
}

function disposeMesh(mesh: THREE.Mesh) {
  mesh.geometry.dispose()
  const material = mesh.material
  if (Array.isArray(material)) material.forEach((entry) => entry.dispose())
  else material.dispose()
}

function applySurfaceFinish(material: THREE.MeshStandardMaterial, finish: SurfaceFinish) {
  if (finish === 'smooth') return

  const fragmentFinish = finish === 'pebbled'
    ? `
      float grain = cadFinishNoise(vCadFinishPosition * 2.8);
      float height = (grain - 0.5) * 0.07
        + (cadFinishNoise(vCadFinishPosition * 7.2) - 0.5) * 0.012;
      diffuseColor.rgb *= 0.97 + grain * 0.06;
      normal = cadFinishPerturbNormal(-vViewPosition, normal, height);
    `
    : `
      float grain = cadFinishNoise(vCadFinishPosition * 2.2);
      vec3 cellPosition = vCadFinishPosition * 0.78;
      vec3 cellId = floor(cellPosition);
      vec3 cellLocal = fract(cellPosition) - 0.5;
      vec3 fleckCenter = vec3(
        cadFinishHash(cellId),
        cadFinishHash(cellId + 17.0),
        cadFinishHash(cellId + 43.0)
      ) - 0.5;
      float fleckRadius = mix(0.08, 0.23, cadFinishHash(cellId + 71.0));
      float fleck = 1.0 - smoothstep(fleckRadius * 0.65, fleckRadius, length(cellLocal - fleckCenter * 0.55));
      float height = (grain - 0.5) * 0.045 + (fleck - 0.3) * 0.006;
      diffuseColor.rgb *= 0.88 + grain * 0.2;
      diffuseColor.rgb *= 1.0 - fleck * 0.58;
      normal = cadFinishPerturbNormal(-vViewPosition, normal, height);
    `

  material.customProgramCacheKey = () => `cad-surface-finish-${finish}-v1`
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCadFinishPosition;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvCadFinishPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vCadFinishPosition;

float cadFinishHash(vec3 point) {
  point = fract(point * vec3(0.1031, 0.1030, 0.0973));
  point += dot(point, point.yzx + 33.33);
  return fract((point.x + point.y) * point.z);
}

float cadFinishNoise(vec3 point) {
  vec3 cell = floor(point);
  vec3 blend = fract(point);
  blend = blend * blend * (3.0 - 2.0 * blend);
  float n000 = cadFinishHash(cell);
  float n100 = cadFinishHash(cell + vec3(1.0, 0.0, 0.0));
  float n010 = cadFinishHash(cell + vec3(0.0, 1.0, 0.0));
  float n110 = cadFinishHash(cell + vec3(1.0, 1.0, 0.0));
  float n001 = cadFinishHash(cell + vec3(0.0, 0.0, 1.0));
  float n101 = cadFinishHash(cell + vec3(1.0, 0.0, 1.0));
  float n011 = cadFinishHash(cell + vec3(0.0, 1.0, 1.0));
  float n111 = cadFinishHash(cell + vec3(1.0, 1.0, 1.0));
  float lower = mix(mix(n000, n100, blend.x), mix(n010, n110, blend.x), blend.y);
  float upper = mix(mix(n001, n101, blend.x), mix(n011, n111, blend.x), blend.y);
  return mix(lower, upper, blend.z);
}

vec3 cadFinishPerturbNormal(vec3 surfacePosition, vec3 surfaceNormal, float height) {
  vec3 sigmaX = dFdx(surfacePosition);
  vec3 sigmaY = dFdy(surfacePosition);
  vec3 r1 = cross(sigmaY, surfaceNormal);
  vec3 r2 = cross(surfaceNormal, sigmaX);
  float determinant = dot(sigmaX, r1) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 gradient = sign(determinant) * (dFdx(height) * r1 + dFdy(height) * r2);
  return normalize(abs(determinant) * surfaceNormal - gradient);
}
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${fragmentFinish}`)
  }
}

function updateHighlight(mesh: THREE.Mesh, featureSelected: boolean, faceSelected: boolean, hasFaceSelection: boolean) {
  const material = mesh.material as THREE.MeshStandardMaterial
  const baseColor = mesh.userData.baseColor as THREE.Color | undefined
  if (baseColor) material.color.copy(baseColor)
  if (hasFaceSelection && featureSelected && !faceSelected) material.color.multiplyScalar(0.52)
  if (faceSelected) material.color.lerp(new THREE.Color('#ffd18a'), 0.2)
  material.emissive.set(faceSelected ? '#ed982f' : featureSelected && !hasFaceSelection ? '#80511f' : '#000000')
  material.emissiveIntensity = faceSelected ? 0.25 : featureSelected && !hasFaceSelection ? 0.1 : 0
}

function clearOutline(scene: THREE.Scene | null, outlineRef: { current: THREE.Box3Helper[] }) {
  if (!scene) return
  for (const outline of outlineRef.current) {
    scene.remove(outline)
    outline.geometry.dispose()
    const material = outline.material
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose())
    else material.dispose()
  }
  outlineRef.current = []
}

function positionCamera(camera: THREE.PerspectiveCamera, center: THREE.Vector3, distance: number, view: CameraView) {
  if (view === 'top') camera.position.set(center.x, center.y, center.z + distance * 1.4)
  if (view === 'bottom') camera.position.set(center.x, center.y, center.z - distance * 1.4)
  if (view === 'front') camera.position.set(center.x, center.y - distance * 1.4, center.z + distance * 0.14)
  if (view === 'back') camera.position.set(center.x, center.y + distance * 1.4, center.z + distance * 0.14)
  if (view === 'left') camera.position.set(center.x - distance * 1.4, center.y, center.z + distance * 0.14)
  if (view === 'right') camera.position.set(center.x + distance * 1.4, center.y, center.z + distance * 0.14)
  if (view === 'iso') camera.position.set(center.x + distance, center.y - distance * 1.15, center.z + distance * 0.8)
}

function clearDimensions(group: THREE.Group) {
  for (const object of [...group.children]) {
    if (object instanceof THREE.Line) {
      object.geometry.dispose()
      const material = object.material as THREE.Material
      material.dispose()
    }
    group.remove(object)
  }
}
