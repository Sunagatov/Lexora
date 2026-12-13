import {useSyncExternalStore} from 'react'
import {useQuery} from '@tanstack/react-query'
import {languagePreferences, subscribeLanguages} from '@/features/languages/api'
import {loadDueRecallWords} from '../model/recallHistory'
import {SavedRecallPractice} from './StatsEntryExplorer'
import './practice.css'

export function DailyPractice({onClose}: {onClose: () => void}) {
  const {language, translationLanguage} = useSyncExternalStore(subscribeLanguages, languagePreferences)
  const {data, isError, refetch} = useQuery({
    queryKey: ['daily-practice', language, translationLanguage],
    queryFn: ({signal}) => loadDueRecallWords(language, translationLanguage, signal),
    networkMode: 'always', retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  return <div className="main-inner">
    <section className="daily-practice">
      <h2>Daily practice</h2>
      <p>Missed words come first when due. Your answers schedule the next review without changing word ratings.</p>
      {data?.length
        ? <SavedRecallPractice key={language + translationLanguage} language={language} translationLanguage={translationLanguage}
            words={data} onClose={onClose} />
        : <>
          <p role="status">{isError ? 'Could not load practice words.' : data ? 'All caught up for this language pair.' : 'Loading today’s words…'}</p>
          {isError && <button type="button" className="btn btn-ghost" onClick={() => void refetch()}>Retry</button>}
          <button type="button" className="btn btn-ghost" onClick={onClose}>Back to mix</button>
        </>}
    </section>
  </div>
}
