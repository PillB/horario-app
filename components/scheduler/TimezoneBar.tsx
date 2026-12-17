import React, { useState, useEffect } from 'react'
import { View, StyleSheet } from 'react-native'
import { ThemedText } from '@/components/ThemedText'
import { Colors, brand, type ThemeColors } from '@/constants/Colors'
import { useColorScheme } from '@/hooks/useColorScheme'
import { useT } from '@/contexts/LocaleContext'
import { useHasMounted } from '@/hooks/useHasMounted'
import { getDeviceTimeZone } from '@/utils/businessTimeZone'
import { isValidTimeZone, offsetMinutesAt, wallClockAt } from '@/utils/zonedTime'

/** "UTC-5", "UTC+5:30", "UTC+0" for the zone's offset at `ms`. */
export function utcOffsetLabel(ms: number, timeZone: string): string {
  const total = offsetMinutesAt(ms, timeZone)
  const sign = total >= 0 ? '+' : '-'
  const hours = Math.floor(Math.abs(total) / 60)
  const mins = Math.abs(total) % 60
  return mins === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${mins.toString().padStart(2, '0')}`
}

function formatTime(ms: number, timeZone: string): string {
  const minute = wallClockAt(ms, timeZone).minuteOfDay
  return `${Math.floor(minute / 60).toString().padStart(2, '0')}:${(minute % 60).toString().padStart(2, '0')}`
}

function formatDate(ms: number, timeZone: string): string {
  const date = new Date(ms)
  const weekday = date.toLocaleDateString(undefined, { weekday: 'short', timeZone })
  const day = Number(wallClockAt(ms, timeZone).dateKey.slice(8))
  const month = date.toLocaleDateString(undefined, { month: 'short', timeZone })
  return `${weekday} ${day} ${month}`
}

/**
 * The zone the scheduler plans in, with its date and time now. `timeZone` is the business
 * zone the roster step and auto-assign use (the chosen location's, CHG-144); without it the
 * device's zone is shown, which is also what getBusinessTimeZone falls back to.
 */
export function TimezoneBar({ timeZone }: { timeZone?: string } = {}): React.JSX.Element {
  const { t } = useT()
  const colorScheme = useColorScheme()
  const scheme = colorScheme ?? 'light'
  const colors: ThemeColors = Colors[scheme]

  const [now, setNow] = useState<Date>(() => new Date())

  useEffect(() => {
    const interval = setInterval(() => {
      setNow(new Date())
    }, 60_000)
    return () => {
      clearInterval(interval)
    }
  }, [])

  // The zone, date and time depend on the clock (and, without a location, the device). The static web HTML
  // is rendered at build time on another machine, so they are only shown after
  // mount; rendering them earlier breaks hydration (QA U3, React error #418).
  const hasMounted = useHasMounted()
  const zone = hasMounted ? (timeZone && isValidTimeZone(timeZone) ? timeZone : getDeviceTimeZone()) : ''
  const ms = now.getTime()
  const tzName = zone
  const utcOffset = hasMounted ? utcOffsetLabel(ms, zone) : ''
  const timeStr = hasMounted ? formatTime(ms, zone) : ''
  const dateStr = hasMounted ? formatDate(ms, zone) : ''
  const tzDisplay = hasMounted ? `${tzName} (${utcOffset})` : ''

  const accessibilityLabel = hasMounted
    ? `${t('timezone.schedulingIn')} ${tzName}, ${timeStr}`
    : t('timezone.schedulingIn')

  const styles = StyleSheet.create({
    container: {
      height: 44,
      width: '100%',
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderLeftWidth: 3,
      borderLeftColor: brand.primary,
      paddingHorizontal: 10,
    },
    icon: {
      fontSize: 16,
      marginRight: 6,
    },
    labelText: {
      fontSize: 12,
      color: colors.textSecondary,
      marginRight: 4,
    },
    tzText: {
      fontSize: 13,
      color: colors.text,
    },
    spacer: {
      flex: 1,
    },
    dateText: {
      fontSize: 13,
      color: colors.text,
      marginRight: 4,
    },
    separator: {
      fontSize: 12,
      color: colors.textSecondary,
      marginRight: 4,
    },
    timeText: {
      fontSize: 13,
      color: colors.text,
    },
  })

  return (
    <View
      style={styles.container}
      accessibilityRole="text"
      accessibilityLabel={accessibilityLabel}
    >
      <ThemedText style={styles.icon}>⏰</ThemedText>
      <ThemedText style={styles.labelText}>
        {t('timezone.schedulingIn')}
      </ThemedText>
      <ThemedText style={styles.tzText}>{tzDisplay}</ThemedText>
      <View style={styles.spacer} />
      {hasMounted ? (
        <>
          <ThemedText style={styles.dateText}>{dateStr}</ThemedText>
          <ThemedText style={styles.separator}>·</ThemedText>
          <ThemedText style={styles.timeText}>{timeStr}</ThemedText>
        </>
      ) : null}
    </View>
  )
}