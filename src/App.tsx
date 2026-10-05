import { useEffect, useRef, useState } from 'react'
import {
  Box,
  Check,
  ChevronDown,
  Circle,
  Copy,
  Focus,
  Grid2X2,
  Layers,
  Send,
  Terminal as TerminalIcon,
} from 'lucide-react'
import { ThreeViewport } from './ThreeViewport'
import type { CameraView, GeometrySelection, ModelAppearance, PinnedDimension, PreviewFace, SelectionMode, ViewportContext } from './ThreeViewport'
import { TerminalPanel } from './TerminalPanel'
import type { TerminalPanelHandle } from './TerminalPanel'
import './App.css'

interface FeatureInfo {
  id: string
  name: string
  color: string
  kind: string
  volume: number
  bounds: { min: number[]; max: number[]; size: number[] }
  solidCount: number
  faceCount: number
  mesh: string
}

interface ModelManifest {
  modelId: string
  sourcePath: string
  name: string
  units: string
  revision: string
  generatedAt: string
  valid: boolean
  bounds: { min: number[]; max: number[]; size: number[] }
  volume: number
  solidCount: number
  faceCount: number
  faces: PreviewFace[]
  features: FeatureInfo[]
  partsArchive?: string
}

interface ModelCatalogEntry {
  id: string
  name: string
  sourcePath: string
  manifest: string | null
  revision: string | null
  rendered: boolean
}

interface ModelCatalog {
  activeModelId: string
  models: ModelCatalogEntry[]
}

interface ContextMenuState extends ViewportContext {
  left: number
  top: number
}

const defaultAppearance: ModelAppearance = { bodies: {}, faces: {} }
const colorSwatches = ['#779393', '#ddb16d', '#e8e8e1', '#464d52', '#d46b63', '#dd924e', '#e8c75e', '#85b77b', '#5da995', '#69a7cc', '#7f88cf', '#b383bc']

function uniqueSelections(items: GeometrySelection[]) {
  return items.filter((item, index) => items.findIndex((candidate) => candidate.featureId === item.featureId && candidate.faceId === item.faceId) === index)
}

function App() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false)
  const [manifest, setManifest] = useState<ModelManifest | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(null)
  const [selectedItems, setSelectedItems] = useState<GeometrySelection[]>([])
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('body')
  const [cameraView, setCameraView] = useState<CameraView>('iso')
  const [showGrid, setShowGrid] = useState(false)
  const [agentRequest, setAgentRequest] = useState('')
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [pinnedDimensions, setPinnedDimensions] = useState<PinnedDimension[]>([])
  const [savedAppearance, setSavedAppearance] = useState<{ modelId: string; colors: ModelAppearance } | null>(null)
  const [customColor, setCustomColor] = useState('#779393')
  const [savingColor, setSavingColor] = useState(false)
  const [notice, setNotice] = useState('')
  const modelSwitcherRef = useRef<HTMLDivElement>(null)
  const cameraMenuRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<TerminalPanelHandle>(null)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const updateKeyboardInset = () => {
      const coveredHeight = window.innerHeight - viewport.height - viewport.offsetTop
      const keyboardInset = coveredHeight > 120 ? coveredHeight : 0
      document.documentElement.style.setProperty('--keyboard-inset', `${Math.max(0, Math.ceil(keyboardInset))}px`)
    }
    const resetKeyboardInset = () => document.documentElement.style.setProperty('--keyboard-inset', '0px')

    updateKeyboardInset()
    viewport.addEventListener('resize', updateKeyboardInset)
    viewport.addEventListener('scroll', updateKeyboardInset)
    window.addEventListener('resize', updateKeyboardInset)
    return () => {
      viewport.removeEventListener('resize', updateKeyboardInset)
      viewport.removeEventListener('scroll', updateKeyboardInset)
      window.removeEventListener('resize', updateKeyboardInset)
      resetKeyboardInset()
    }
  }, [])

  useEffect(() => {
    if (!modelMenuOpen && !cameraMenuOpen && !contextMenu) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (modelMenuOpen && !modelSwitcherRef.current?.contains(target)) setModelMenuOpen(false)
      if (cameraMenuOpen && !cameraMenuRef.current?.contains(target)) setCameraMenuOpen(false)
      if (contextMenu && !(target instanceof Element && target.closest('.selection-context-menu'))) setContextMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setModelMenuOpen(false)
        setCameraMenuOpen(false)
        setContextMenu(null)
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [modelMenuOpen, cameraMenuOpen, contextMenu])

  useEffect(() => {
    let active = true
    let latestCatalog = ''
    const refreshCatalog = async () => {
      try {
        const response = await fetch(`/generated/catalog.json?poll=${Date.now()}`, { cache: 'no-store' })
        if (!response.ok) return
        const next = await response.json() as ModelCatalog
        const signature = `${next.activeModelId}:${next.models.map((model) => `${model.id}=${model.revision ?? 'source'}`).join(',')}`
        if (!active || signature === latestCatalog) return
        latestCatalog = signature
        setCatalog(next)
        setSelectedModelId((current) => {
          const rendered = next.models.filter((model) => model.rendered)
          if (current && rendered.some((model) => model.id === current)) return current
          if (rendered.some((model) => model.id === next.activeModelId)) return next.activeModelId
          return rendered[0]?.id ?? null
        })
      } catch {
        // The first catalog is created by the Python CAD CLI.
      }
    }
    void refreshCatalog()
    const interval = window.setInterval(() => void refreshCatalog(), 1600)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    if (!selectedModelId) return
    let active = true
    let latestRevision = ''
    const refreshModel = async () => {
      try {
        const response = await fetch(`/generated/models/${encodeURIComponent(selectedModelId)}/manifest.json?poll=${Date.now()}`, { cache: 'no-store' })
        if (!response.ok) return
        const next = await response.json() as ModelManifest
        if (!active || next.revision === latestRevision) return
        const regenerated = latestRevision !== ''
        latestRevision = next.revision
        setManifest(next)
        try {
          const saved = JSON.parse(localStorage.getItem(`cad-dimensions:${next.modelId}:${next.revision}`) ?? '[]') as PinnedDimension[]
          setPinnedDimensions(Array.isArray(saved) ? saved.filter((pin) => typeof pin.faceId === 'string' && typeof pin.edgeId === 'string' && typeof pin.targetLength === 'string') : [])
        } catch { setPinnedDimensions([]) }
        setSelectedId((current) => regenerated && next.features.some((feature) => feature.id === current)
          ? current
          : next.features[0]?.id ?? null)
        setSelectedFaceId((current) => regenerated && next.faces.some((face) => face.id === current) ? current : null)
        setSelectedItems((current) => {
          const kept = regenerated ? current.filter((item) => next.features.some((feature) => feature.id === item.featureId)
            && (!item.faceId || next.faces.some((face) => face.id === item.faceId))) : []
          return kept.length ? kept : next.features[0] ? [{ featureId: next.features[0].id, faceId: null }] : []
        })
        if (regenerated) setNotice('Model updated')
      } catch {
        // The selected model may not have been rendered yet.
      }
    }
    void refreshModel()
    const interval = window.setInterval(() => void refreshModel(), 1600)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [selectedModelId])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 2400)
    return () => window.clearTimeout(timeout)
  }, [notice])

  const currentManifest = manifest?.modelId === selectedModelId ? manifest : null
  const availableModels = catalog?.models.filter((model) => model.rendered) ?? []
  const selectedFeature = currentManifest?.features.find((feature) => feature.id === selectedId) ?? null
  const selectedFace = currentManifest?.faces.find((face) => face.id === selectedFaceId) ?? null
  const selectedContext = contextMenu
    ? { featureId: contextMenu.featureId, faceId: contextMenu.faceId, selections: contextMenu.selections }
    : { featureId: selectedId, faceId: selectedFaceId, selections: selectedItems }

  const appearance = savedAppearance?.modelId === selectedModelId ? savedAppearance.colors : defaultAppearance
  useEffect(() => {
    if (!selectedModelId) return
    let active = true
    void fetch(`/api/models/${selectedModelId}/appearance`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) return
      const colors = await response.json() as ModelAppearance
      if (active) setSavedAppearance({ modelId: selectedModelId, colors })
    }).catch(() => {})
    return () => { active = false }
  }, [selectedModelId])

  const saveColor = async (color: string | null) => {
    if (!contextMenu || !selectedModelId) return
    setSavingColor(true)
    try {
      const selections = contextMenu.selections.length ? contextMenu.selections : [{ featureId: contextMenu.featureId, faceId: contextMenu.faceId }]
      const ordered = [...selections.filter((item) => !item.faceId), ...selections.filter((item) => item.faceId)]
      let colors = appearance
      for (const item of ordered) {
        const response = await fetch(`/api/models/${selectedModelId}/appearance`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: item.faceId ? 'face' : 'body', id: item.faceId ?? item.featureId, color }),
        })
        if (!response.ok) throw new Error('Color save failed')
        colors = await response.json() as ModelAppearance
      }
      setSavedAppearance({ modelId: selectedModelId, colors })
      setContextMenu(null)
      setNotice(color ? 'Color saved' : 'Default color restored')
    } catch { setNotice('Could not save color') }
    finally { setSavingColor(false) }
  }

  const dimensionStorageKey = currentManifest ? `cad-dimensions:${currentManifest.modelId}:${currentManifest.revision}` : null

  const saveDimensions = (next: PinnedDimension[]) => {
    setPinnedDimensions(next)
    if (dimensionStorageKey) localStorage.setItem(dimensionStorageKey, JSON.stringify(next))
  }
  const toggleDimension = (faceId: string, edgeId: string) => {
    const exists = pinnedDimensions.some((pin) => pin.faceId === faceId && pin.edgeId === edgeId)
    saveDimensions(exists ? pinnedDimensions.filter((pin) => pin.faceId !== faceId || pin.edgeId !== edgeId) : [...pinnedDimensions, { faceId, edgeId, targetLength: '' }])
  }

  const selectViewport = (featureId: string | null, faceId: string | null, additive = false) => {
    setSelectedId(featureId)
    setSelectedFaceId(faceId)
    setSelectedItems((current) => {
      if (!featureId) return additive ? current : []
      const next = { featureId, faceId }
      if (!additive) return [next]
      return current.some((item) => item.featureId === featureId && item.faceId === faceId) ? current : [...current, next]
    })
    setContextMenu(null)
  }

  const openContextMenu = (selection: ViewportContext, additive = false) => {
    const face = currentManifest?.faces.find((item) => item.id === selection.faceId)
    const feature = currentManifest?.features.find((item) => item.id === selection.featureId)
    setCustomColor((selection.faceId ? appearance.faces[selection.faceId] : undefined) ?? appearance.bodies[selection.featureId] ?? face?.color ?? feature?.color ?? '#779393')
    setSelectedId(selection.featureId)
    setSelectedFaceId(selection.faceId)
    const selections = additive
      ? uniqueSelections([...selectedItems, { featureId: selection.featureId, faceId: selection.faceId }])
      : selectedItems.some((item) => item.featureId === selection.featureId && item.faceId === selection.faceId)
        ? selectedItems
        : [{ featureId: selection.featureId, faceId: selection.faceId }]
    setSelectedItems(selections)
    setContextMenu({
      ...selection,
      selections,
      left: Math.max(8, Math.min(selection.x, window.innerWidth - 238)),
      top: Math.max(8, Math.min(selection.y, window.innerHeight - 330)),
    })
  }

  const makeTaskBrief = (featureId: string | null, faceId: string | null, selections: GeometrySelection[]) => {
    if (!currentManifest) return ''
    const feature = currentManifest.features.find((item) => item.id === featureId)
    const face = currentManifest.faces.find((item) => item.id === faceId)
    const selectionLines = selections.length > 1
      ? [`Selected geometry (${selections.length}):`, ...selections.map((item) => {
        const itemFeature = currentManifest.features.find((entry) => entry.id === item.featureId)
        const itemFace = currentManifest.faces.find((entry) => entry.id === item.faceId)
        return itemFace
          ? `- Face ${itemFace.index} (${itemFace.surfaceType}, ${itemFace.area.toFixed(2)} mm²) on ${itemFeature?.name ?? 'unknown body'}; face id ${itemFace.id}.`
          : `- Body/feature ${itemFeature?.name ?? item.featureId}; feature id ${item.featureId}.`
      })]
      : [face
        ? `Selected BREP face: ${face.name} (${face.surfaceType}, ${face.area.toFixed(2)} mm²) on ${feature?.name ?? 'unknown body'}; face id ${face.id}.`
        : feature
          ? `Selected body/feature: ${feature.name}; feature id ${feature.id}.`
          : 'Selection: the whole model.']
    return [
      `Update the CAD model "${currentManifest.name}".`,
      `Source file: ${currentManifest.sourcePath}. Model id: ${currentManifest.modelId}.`,
      ...selectionLines,
      ...pinnedDimensions.flatMap((pin) => {
        const pinnedFace = currentManifest.faces.find((item) => item.id === pin.faceId)
        const edge = pinnedFace?.edges?.find((item) => item.id === pin.edgeId)
        if (!edge) return []
        return [`Pinned edge: ${pin.edgeId} on ${pin.faceId}; ${edge.curveType} length ${edge.length.toFixed(3)} mm; endpoints ${JSON.stringify([edge.points[0], edge.points[edge.points.length - 1]])}.${pin.targetLength ? ` Requested length: ${pin.targetLength} mm.` : ''}`]
      }),
      '',
      'Requested change:',
      agentRequest.trim() || '[Add the design change here.]',
      '',
      `Edit only ${currentManifest.sourcePath} and preserve unrelated geometry. Then run:`,
      `uv run cad validate ${currentManifest.modelId}`,
      `uv run cad render ${currentManifest.modelId}`,
    ].join('\n')
  }

  const copyTask = async (featureId = selectedContext.featureId, faceId = selectedContext.faceId, selections = selectedContext.selections) => {
    const brief = makeTaskBrief(featureId, faceId, selections)
    if (!brief) return
    setContextMenu(null)
    setNotice('Copying task brief…')
    let timeoutId = 0
    const write = navigator.clipboard?.writeText(brief)
    const copied = write
      ? await Promise.race([
        write.then(() => true).catch(() => false),
        new Promise<boolean>((resolve) => { timeoutId = window.setTimeout(() => resolve(false), 1200) }),
      ])
      : false
    window.clearTimeout(timeoutId)
    if (copied) {
      setNotice('Task brief copied')
      return
    }

    const fallback = document.createElement('textarea')
    fallback.value = brief
    fallback.style.position = 'fixed'
    fallback.style.opacity = '0'
    document.body.appendChild(fallback)
    fallback.select()
    const fallbackCopied = document.execCommand('copy')
    fallback.remove()
    setNotice(fallbackCopied ? 'Task brief copied' : 'Copy unavailable; send the brief to terminal')
  }

  const sendTaskToTerminal = (featureId = selectedContext.featureId, faceId = selectedContext.faceId, selections = selectedContext.selections) => {
    const brief = makeTaskBrief(featureId, faceId, selections)
    if (!brief) return
    setTerminalOpen(true)
    terminalRef.current?.paste(brief)
    terminalRef.current?.focus()
    setContextMenu(null)
    setNotice('Task pasted in terminal · press Enter when ready')
  }

  const resetView = () => setCameraView('iso')

  return (
    <main className="app-frame app-viewport">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Form CAD home" onClick={(event) => event.preventDefault()}>
          <span className="brand-mark"><Box size={17} /></span><span>FORM<span>/</span>CAD</span>
        </a>

        <div className="model-switcher" ref={modelSwitcherRef}>
          <button type="button" className="model-switch-trigger" aria-label="Switch model" aria-expanded={modelMenuOpen} onClick={() => setModelMenuOpen((open) => !open)}>
            <span>{availableModels.find((model) => model.id === selectedModelId)?.name ?? 'Waiting for a rendered model'}</span><ChevronDown size={14} />
          </button>
          {modelMenuOpen && (
            <div className="model-switch-menu" role="menu" aria-label="Rendered models">
              {availableModels.map((model) => (
                <button key={model.id} type="button" role="menuitemradio" aria-checked={model.id === selectedModelId} className={model.id === selectedModelId ? 'selected' : ''} onClick={() => {
                  setSelectedModelId(model.id)
                  setSelectedId(null)
                  setSelectedFaceId(null)
                  setSelectedItems([])
                  setContextMenu(null)
                  setSelectionMode('body')
                  setModelMenuOpen(false)
                }}>
                  <span>{model.name}</span><small>{model.id}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="topbar-actions">
          {selectedModelId && <a className="export-link" href={`/generated/models/${selectedModelId}/model.step`} download={`${selectedModelId}.step`} aria-label="Export STEP model">Export STEP</a>}
          {currentManifest?.partsArchive && <a className="parts-link" href={currentManifest.partsArchive} download={`${selectedModelId}-parts.zip`}>Parts ZIP</a>}
          <button className={`terminal-toggle${terminalOpen ? ' active' : ''}`} type="button" aria-pressed={terminalOpen} onClick={() => setTerminalOpen((open) => !open)}><TerminalIcon size={15} /><span>Terminal</span></button>
        </div>
      </header>

      <div className="workspace-grid">
        <aside className="feature-panel" aria-label="Model bodies">
          <div className="panel-heading"><Layers size={15} /><span>BODIES</span><span className="body-count">{currentManifest?.features.length ?? 0}</span></div>
          <div className="feature-list">
            {currentManifest?.features.map((feature) => {
              const selectedCount = selectedItems.filter((item) => item.featureId === feature.id).length
              const selected = selectedCount > 0
              return (
                <button key={feature.id} type="button" className={`feature-item${selected ? ' selected' : ''}`} aria-pressed={selected} aria-label={`${feature.name}${selectedCount > 1 ? `, ${selectedCount} items selected` : selected ? ', selected' : ''}`} onClick={(event) => {
                  selectViewport(feature.id, null, event.shiftKey)
                  if (!event.shiftKey) setSelectionMode('body')
                }} onContextMenu={(event) => {
                  event.preventDefault()
                  openContextMenu({ featureId: feature.id, faceId: null, selections: selectedItems, x: event.clientX, y: event.clientY })
                }}>
                  <span className="feature-color" style={{ background: appearance.bodies[feature.id] ?? feature.color }} />
                  <span className="feature-copy"><strong>{feature.name}</strong><small>{feature.kind}</small></span>
                  <span className="feature-solid-count">{selectedCount > 1 ? `${selectedCount} selected` : feature.solidCount}</span>
                </button>
              )
            })}
            {!currentManifest && <p className="panel-empty">Render a model with <code>uv run cad render-all</code>.</p>}
          </div>
        </aside>

        <section className={`viewport-panel${terminalOpen ? ' terminal-open' : ''}`} aria-label="Interactive CAD viewer">
          <div className="viewport-toolbar">
            <div className="mode-switch" role="group" aria-label="Selection mode">
              <button type="button" className={selectionMode === 'body' ? 'active' : ''} aria-pressed={selectionMode === 'body'} onClick={() => {
                setSelectionMode('body')
                setSelectedFaceId(null)
              }}><Box size={14} />Body</button>
              <button type="button" className={selectionMode === 'face' ? 'active' : ''} aria-pressed={selectionMode === 'face'} onClick={() => setSelectionMode('face')}><Circle size={13} />Face</button>
            </div>
            <div className="view-tools">
              <button className={`tool-button${showGrid ? ' active' : ''}`} type="button" aria-label="Toggle grid" aria-pressed={showGrid} title="Toggle grid" onClick={() => setShowGrid((current) => !current)}><Grid2X2 size={15} /></button>
              <button className="tool-button" type="button" aria-label="Reset isometric view" title="Fit model" onClick={resetView}><Focus size={15} /></button>
              <div className="camera-menu" ref={cameraMenuRef}>
                <button className="camera-trigger" type="button" aria-expanded={cameraMenuOpen} onClick={() => setCameraMenuOpen((open) => !open)}>{cameraView.toUpperCase()}<ChevronDown size={13} /></button>
                {cameraMenuOpen && (
                  <div className="camera-options" role="menu" aria-label="Standard views">
                    {(['iso', 'top', 'bottom', 'front', 'back', 'left', 'right'] as CameraView[]).map((view) => (
                      <button type="button" role="menuitemradio" aria-checked={cameraView === view} className={cameraView === view ? 'selected' : ''} key={view} onClick={() => {
                        setCameraView(view)
                        setCameraMenuOpen(false)
                      }}>{view === 'iso' ? 'Isometric' : view[0].toUpperCase() + view.slice(1)}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="viewport-stage">
            {currentManifest ? (
              <ThreeViewport
                features={currentManifest.features}
                faces={currentManifest.faces}
                revision={currentManifest.revision}
                selectedFeatureId={selectedId}
                selectedFaceId={selectedFaceId}
                selectedItems={selectedItems}
                selectionMode={selectionMode}
                cameraView={cameraView}
                showGrid={showGrid}
                onSelect={selectViewport}
                onContextMenu={openContextMenu}
                appearance={appearance}
                pinnedDimensions={pinnedDimensions}
                onToggleDimension={toggleDimension}
              />
            ) : <div className="preview-empty"><Box size={22} /><strong>No rendered model</strong><span>Run <code>uv run cad render-all</code> in the terminal.</span></div>}

            {currentManifest && (
              <div className="viewport-dimensions" aria-label="Model dimensions">
                <BoundsReadout label="Model bounds" size={currentManifest.bounds.size} units={currentManifest.units} />
                {selectedFeature && !selectedFace && (
                  <BoundsReadout
                    label={`${selectedFeature.name} bounds`}
                    size={selectedFeature.bounds.size}
                    units={currentManifest.units}
                  />
                )}
                {selectedFace && <div className="viewport-face-area">{selectedFace.name} · Area <strong>{selectedFace.area.toLocaleString(undefined, { maximumFractionDigits: 2 })} {currentManifest.units}²</strong></div>}
                {pinnedDimensions.length > 0 && (
                  <div className="pinned-dimensions" aria-label="Pinned edge dimensions">
                    <div className="bounds-label">PINNED EDGES · requested length</div>
                    {pinnedDimensions.map((pin) => {
                      const face = currentManifest.faces.find((item) => item.id === pin.faceId)
                      const edge = face?.edges?.find((item) => item.id === pin.edgeId)
                      if (!edge) return null
                      return <div className="pinned-dimension-row" key={pin.edgeId}>
                        <span title={pin.edgeId}>F{face?.index} / E{edge.index} · {edge.length.toFixed(1)}</span>
                        <input type="number" min="0.01" step="0.1" placeholder="New mm" aria-label={`Requested length for face ${face?.index} edge ${edge.index}`} value={pin.targetLength} onChange={(event) => saveDimensions(pinnedDimensions.map((item) => item.edgeId === pin.edgeId ? { ...item, targetLength: event.target.value } : item))} />
                        <button type="button" aria-label={`Remove pinned edge ${edge.index}`} onClick={() => toggleDimension(pin.faceId, pin.edgeId)}>×</button>
                      </div>
                    })}
                    <button className="pinned-send" type="button" onClick={() => sendTaskToTerminal()}>Send dimensions to terminal</button>
                  </div>
                )}
              </div>
            )}

            <div className="viewer-hint">Drag to orbit <span>·</span> Right-drag to pan <span>·</span> Shift-click or long-press to add</div>
            {notice && <div className="toast"><Check size={14} />{notice}</div>}
            {contextMenu && (
              <div className="selection-context-menu" role="menu" aria-label="Selected geometry actions" style={{ left: contextMenu.left, top: contextMenu.top }}>
                <div className="context-heading">{contextMenu.selections.length > 1 ? `${contextMenu.selections.length} SELECTED ITEMS` : contextMenu.faceId ? 'SELECTED FACE' : 'SELECTED BODY'}</div>
                <div className="context-colors" role="group" aria-label={contextMenu.faceId ? 'Face color' : 'Body color'}>
                  <div className="context-color-label">COLOR</div>
                  <div className="color-swatches">
                    {colorSwatches.map((color) => <button key={color} type="button" className="color-swatch" aria-label={`Set color ${color}`} title={color} disabled={savingColor} style={{ background: color }} onClick={() => void saveColor(color)} />)}
                  </div>
                  <form className="custom-color" onSubmit={(event) => { event.preventDefault(); if (/^#[0-9a-f]{6}$/i.test(customColor)) void saveColor(customColor) }}>
                    <input type="text" aria-label="Custom hex color" spellCheck={false} maxLength={7} pattern="#[0-9a-fA-F]{6}" value={customColor} onChange={(event) => setCustomColor(event.target.value)} />
                    <button type="submit" disabled={savingColor || !/^#[0-9a-f]{6}$/i.test(customColor)}>Apply</button>
                  </form>
                  <button className="reset-color" type="button" disabled={savingColor} onClick={() => void saveColor(null)}>Reset color</button>
                </div>
                <button type="button" role="menuitem" onClick={() => sendTaskToTerminal(contextMenu.featureId, contextMenu.faceId)}><Send size={14} />Send task to terminal</button>
                <button type="button" role="menuitem" onClick={() => void copyTask(contextMenu.featureId, contextMenu.faceId)}><Copy size={14} />Copy task brief</button>
              </div>
            )}
          </div>

          <TerminalPanel ref={terminalRef} open={terminalOpen} onClose={() => setTerminalOpen(false)} />
        </section>

        <aside className="inspector-panel" aria-label="Selection inspector">
          <div className="panel-heading"><span className="selection-mark" /><span>{selectedItems.length > 1 ? `${selectedItems.length} SELECTED ITEMS` : 'SELECTION'}</span></div>
          {selectedFeature ? (
            <>
              <div className="selection-summary">
                <span className="feature-color large" style={{ background: (selectedFace ? appearance.faces[selectedFace.id] : undefined) ?? appearance.bodies[selectedFeature.id] ?? selectedFeature.color }} />
                <div><strong>{selectedFace ? `${selectedFeature.name} · Face ${selectedFace.index}` : selectedFeature.name}</strong><small>{selectedFace ? selectedFace.surfaceType : selectedFeature.kind}</small></div>
              </div>
              <dl className="measurements">
                {selectedFace ? <>
                  <Measurement label="Surface" value={selectedFace.surfaceType} />
                  <Measurement label="Area" value={`${selectedFace.area.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currentManifest?.units ?? 'mm'}²`} />
                  <Measurement label="Face ID" value={selectedFace.id} />
                </> : <>
                  <Measurement label="X" value={`${selectedFeature.bounds.size[0].toFixed(1)} mm`} />
                  <Measurement label="Y" value={`${selectedFeature.bounds.size[1].toFixed(1)} mm`} />
                  <Measurement label="Z" value={`${selectedFeature.bounds.size[2].toFixed(1)} mm`} />
                  <Measurement label="Volume" value={`${selectedFeature.volume.toLocaleString(undefined, { maximumFractionDigits: 1 })} mm³`} />
                </>}
                <Measurement label="Source" value={currentManifest?.sourcePath ?? ''} />
              </dl>
            </>
          ) : <p className="panel-empty">Select a body or face in the viewer.</p>}

          <div className="change-note">
            <label htmlFor="agent-request">CHANGE NOTE</label>
            <textarea id="agent-request" placeholder={selectedFace ? 'Describe what should change on this face…' : 'Describe the model change…'} value={agentRequest} onChange={(event) => setAgentRequest(event.target.value)} />
            <button type="button" className="send-task" disabled={!currentManifest} onClick={() => sendTaskToTerminal()}><Send size={14} />Send to terminal</button>
            <button type="button" className="copy-task" disabled={!currentManifest} onClick={() => void copyTask()}><Copy size={14} />Copy task brief</button>
          </div>
        </aside>
      </div>
    </main>
  )
}

function Measurement({ label, value }: { label: string; value: string }) {
  return <div className="measurement"><dt>{label}</dt><dd title={value}>{value}</dd></div>
}

export default App

function BoundsReadout({ label, size, units }: { label: string; size: number[]; units: string }) {
  return (
    <div className="bounds-readout">
      <div className="bounds-label" title={label}>{label}</div>
      <dl>
        {['X', 'Y', 'Z'].map((axis, index) => (
          <div key={axis}><dt>{axis}</dt><dd>{size[index].toFixed(1)} <span>{units}</span></dd></div>
        ))}
      </dl>
    </div>
  )
}
