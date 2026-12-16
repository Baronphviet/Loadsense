import { useEffect, useState } from 'react'
import { Client } from '@stomp/stompjs'
import { api, suiteRunning, websocketUrl } from './api'

export default function useSuiteStream(suiteId, token, initialSuite = null) {
  const [suite, setSuite] = useState(initialSuite)
  const [liveScreenshot, setLiveScreenshot] = useState('')
  const [liveHighlightBox, setLiveHighlightBox] = useState(null)
  const [liveCurrentUrl, setLiveCurrentUrl] = useState('')
  const [liveSteps, setLiveSteps] = useState([])
  const [liveFindings, setLiveFindings] = useState([])
  const [liveBottleneckSamples, setLiveBottleneckSamples] = useState([])
  const [activeCaseId, setActiveCaseId] = useState(null)
  const [connection, setConnection] = useState('idle')

  useEffect(() => {
    setSuite(initialSuite)
    if (initialSuite?.findings?.length) {
      setLiveFindings(initialSuite.findings)
    } else {
      setLiveFindings([])
    }
    if (initialSuite?.bottleneckReport?.timelineSamples?.length) {
      setLiveBottleneckSamples(initialSuite.bottleneckReport.timelineSamples)
    } else {
      setLiveBottleneckSamples([])
    }
    setLiveScreenshot('')
    setLiveHighlightBox(null)
    setLiveCurrentUrl(initialSuite?.targetUrl || '')
    setLiveSteps([])
    setActiveCaseId(null)
  }, [suiteId, initialSuite])

  useEffect(() => {
    if (!suiteId || !token) return
    let disposed = false
    let pollTimer = null
    let isActive = initialSuite ? suiteRunning(initialSuite.runStatus) : true
    const controller = new AbortController()

    const client = new Client({
      brokerURL: websocketUrl(),
      connectHeaders: { Authorization: `Bearer ${token}` },
      reconnectDelay: 2500,
      heartbeatIncoming: 0,
      heartbeatOutgoing: 10000,
    })

    const handleEvent = evt => {
      if (disposed || !evt) return
      if (evt.suiteSnapshot) {
        setSuite(evt.suiteSnapshot)
        if (evt.suiteSnapshot.findings?.length) {
          setLiveFindings(evt.suiteSnapshot.findings)
        }
        if (evt.suiteSnapshot.bottleneckReport?.timelineSamples?.length) {
          setLiveBottleneckSamples(evt.suiteSnapshot.bottleneckReport.timelineSamples)
        }
        if (!suiteRunning(evt.suiteSnapshot.runStatus)) {
          isActive = false
          clearTimeout(pollTimer)
          setActiveCaseId(null)
          setConnection('complete')
          void client.deactivate()
        }
      }
      if (evt.caseId) setActiveCaseId(evt.caseId)
      if (evt.screenshot) setLiveScreenshot(evt.screenshot)
      if (evt.highlightBox !== undefined) setLiveHighlightBox(evt.highlightBox)
      if (evt.currentUrl) setLiveCurrentUrl(evt.currentUrl)
      if (evt.step) {
        setLiveSteps(prev => [...prev.slice(-39), { ...evt.step, caseId: evt.caseId }])
      }
      if (evt.finding) {
        setLiveFindings(prev => (
          prev.some(f => f.findingId === evt.finding.findingId) ? prev : [...prev, evt.finding]
        ))
      }
      if (evt.bottleneckStage) {
        setLiveBottleneckSamples(prev => [...prev, evt.bottleneckStage])
      }
    }

    const poll = async () => {
      if (disposed) return
      try {
        const latest = await api(`/suites/${suiteId}`, { token, signal: controller.signal })
        if (disposed) return
        setSuite(latest)
        if (latest.findings?.length) setLiveFindings(latest.findings)
        if (latest.bottleneckReport?.timelineSamples?.length) {
          setLiveBottleneckSamples(latest.bottleneckReport.timelineSamples)
        }
        if (!suiteRunning(latest.runStatus)) {
          isActive = false
          setActiveCaseId(null)
          setConnection('complete')
          void client.deactivate()
          return
        }
      } catch {
        // ignore transient poll error
      }
      if (!disposed && isActive) {
        pollTimer = setTimeout(poll, 1500)
      }
    }

    if (isActive) {
      setConnection('polling')
      client.onConnect = () => {
        if (disposed || !isActive) return
        setConnection('live')
        client.subscribe(`/user/queue/suites/${suiteId}`, msg => {
          try {
            handleEvent(JSON.parse(msg.body))
          } catch {
            // ignore malformed event
          }
        })
      }
      client.onWebSocketClose = () => {
        if (!disposed && isActive) setConnection('polling')
      }
      client.activate()
      pollTimer = setTimeout(poll, 1200)
    } else {
      setConnection('complete')
    }

    return () => {
      disposed = true
      controller.abort()
      clearTimeout(pollTimer)
      void client.deactivate()
    }
  }, [suiteId, token, initialSuite])

  return {
    suite,
    setSuite,
    liveScreenshot,
    liveHighlightBox,
    liveCurrentUrl,
    liveSteps,
    liveFindings,
    liveBottleneckSamples,
    activeCaseId,
    connection,
  }
}
