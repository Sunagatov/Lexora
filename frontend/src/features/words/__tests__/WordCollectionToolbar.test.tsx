import {useState} from 'react'
import {act, fireEvent, render, screen, within} from '@testing-library/react'
import {describe, expect, it, vi} from 'vitest'
import {WordCollectionToolbar} from '../components/WordCollectionToolbar'

function Toolbar({progressReady = true}: {progressReady?: boolean}) {
  const [search, setSearch] = useState('')
  const change = vi.fn()
  return <WordCollectionToolbar
    progressReady={progressReady}
    wordSearch={search} setWordSearch={setSearch} sortBy="level-asc" setSortBy={change}
    levelFilter="all" setLevelFilter={change} posFilter={null} setPosFilter={change}
    cefrFilter={null} setCefrFilter={change} completeness="all" setCompleteness={change}
    onReset={change} totalWordsOverall={100} topicTotalCount={100} filteredCount={100}
    pageStart={1} pageEnd={50} levelSummary={{1: 100, 3: 0, 4: 0, 5: 0}}
  />
}

describe('permanent vocabulary search', () => {
  it('keeps the collection heading, progress and search controls together below the brand header', () => {
    const {container} = render(<Toolbar />)
    const panel = within(container.querySelector('.toolbar-card') as HTMLElement)

    expect(panel.getByRole('heading', {name: 'All words'})).toBeTruthy()
    expect(panel.getByLabelText('100 matching words').tagName).toBe('SPAN')
    expect(panel.getByRole('button', {name: 'Sort words'})).toBeTruthy()
    expect(panel.getByRole('button', {name: 'Toggle filters'})).toBeTruthy()
    const progress = screen.getByRole('progressbar', {name: 'Topic progress'})
    const search = screen.getByRole('searchbox', {name: 'Search words'})
    expect(progress.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('100.00%')).toBeTruthy()
  })

  it('keeps the collection count while its progress summary is loading', () => {
    render(<Toolbar progressReady={false} />)

    expect(screen.getByLabelText('100 matching words')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('keeps sorting inside the visible viewport as its height changes', () => {
    const viewport = Object.assign(new EventTarget(), {height: 390, offsetTop: 0})
    vi.stubGlobal('visualViewport', viewport)
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('.toolbar-sort-menu') ? DOMRect.fromRect({y: 160}) : originalRect.call(this)
    })
    try {
      render(<Toolbar />)
      fireEvent.click(screen.getByRole('button', {name: 'Sort words'}))
      const menu = screen.getByRole('listbox', {name: 'Sort options'})
      expect(menu.style.maxHeight).toBe('222px')
      act(() => {viewport.height = 250; viewport.dispatchEvent(new Event('resize'))})
      expect(menu.style.maxHeight).toBe('82px')
      act(() => {viewport.height = 844; viewport.dispatchEvent(new Event('resize'))})
      expect(menu.style.maxHeight).toBe('300px')
      fireEvent.click(screen.getByRole('option', {name: 'Oldest'}))
      expect(screen.queryByRole('listbox', {name: 'Sort options'})).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows search immediately without stealing focus or requiring a toggle', () => {
    render(<Toolbar />)
    const input = screen.getByRole('searchbox', {name: 'Search words'})
    expect(input).toBeTruthy()
    expect(document.activeElement).not.toBe(input)
    expect(screen.queryByRole('button', {name: 'Toggle search'})).toBeNull()
  })

  it('keeps the query after focus leaves the search field', () => {
    render(<Toolbar />)
    const filters = screen.getByRole('button', {name: 'Toggle filters'})
    const restingClass = filters.className
    const input = screen.getByRole('searchbox', {name: 'Search words'}) as HTMLInputElement

    act(() => input.focus())
    fireEvent.change(input, {target: {value: 'привет'}})

    act(() => input.blur())
    expect(input.value).toBe('привет')
    expect(within(filters).getByText('1')).toBeTruthy()
    expect(filters.className).toBe(restingClass)

    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}))
    expect(input.value).toBe('')
    expect(within(filters).queryByText('1')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('clears the query and returns focus to the input', () => {
    render(<Toolbar />)
    const input = screen.getByRole('searchbox', {name: 'Search words'}) as HTMLInputElement
    fireEvent.change(input, {target: {value: 'привет'}})
    expect(input.value).toBe('привет')
    fireEvent.click(screen.getByRole('button', {name: 'Clear search'}))
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('button', {name: 'Clear search'})).toBeNull()
  })

  it('exits expanded search with Done or Escape without losing the query', () => {
    render(<Toolbar />)
    const input = screen.getByRole('searchbox', {name: 'Search words'}) as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, {target: {value: 'hola'}})
    fireEvent.click(screen.getByRole('button', {name: 'Done'}))
    expect(input.value).toBe('hola')
    expect(screen.queryByRole('button', {name: 'Done'})).toBeNull()
    fireEvent.focus(input)
    fireEvent.keyDown(input, {key: 'Escape'})
    expect(input.value).toBe('hola')
    expect(screen.queryByRole('button', {name: 'Done'})).toBeNull()
  })

  it('keeps the query visible when Escape dismisses sorting', () => {
    render(<Toolbar />)
    const input = screen.getByRole('searchbox', {name: 'Search words'}) as HTMLInputElement
    fireEvent.change(input, {target: {value: 'hello'}})
    fireEvent.click(screen.getByRole('button', {name: 'Sort words'}))
    expect(screen.getByRole('listbox', {name: 'Sort options'})).toBeTruthy()
    fireEvent.keyDown(document.body, {key: 'Escape'})
    expect(screen.queryByRole('listbox', {name: 'Sort options'})).toBeNull()
    expect(input.value).toBe('hello')
  })

  it.each([20, 200])('measures filtered progress independently of a list response containing %s words', (listCount) => {
    const change = vi.fn()
    render(<WordCollectionToolbar
      wordSearch="" setWordSearch={change} sortBy="level-asc" setSortBy={change}
      levelFilter="all" setLevelFilter={change} posFilter={null} setPosFilter={change}
      cefrFilter="A1" setCefrFilter={change} completeness="all" setCompleteness={change}
      onReset={change} totalWordsOverall={1000} topicTotalCount={1000} filteredCount={listCount}
      pageStart={1} pageEnd={20} levelSummary={{1: 10, 3: 0, 4: 10, 5: 0}}
      progressLabel="Filtered vocabulary progress"
      progressCount={20}
    />)
    const progress = screen.getByRole('progressbar', {name: 'Filtered vocabulary progress'})
    expect(progress.getAttribute('aria-valuenow')).toBe('50')
    expect(progress.getAttribute('aria-valuetext')).toBe('50.00% strong')
  })

  it('shows only the matching count and calculates percentages from that filtered scope', () => {
    const change = vi.fn()
    render(<WordCollectionToolbar
      wordSearch="" setWordSearch={change} sortBy="level-asc" setSortBy={change}
      levelFilter="all" setLevelFilter={change} posFilter="noun" setPosFilter={change}
      cefrFilter="A1" setCefrFilter={change} completeness="all" setCompleteness={change}
      onReset={change} totalWordsOverall={7354} topicTotalCount={7354} filteredCount={850}
      pageStart={1} pageEnd={50} levelSummary={{1: 680, 3: 0, 4: 170, 5: 0}}
      progressCount={850}
    />)
    const filters = screen.getByRole('button', {name: 'Toggle filters'})
    expect(within(filters).getByText('2')).toBeTruthy()
    expect(filters.classList.contains('toolbar-filter-toggle-active')).toBe(false)
    expect(screen.getByLabelText('850 matching words').textContent).toBe('· 850')
    expect(screen.queryByText(/7,354/)).toBeNull()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe('20.00% strong')
    expect(screen.getByText('80.00%')).toBeTruthy()
  })
})
