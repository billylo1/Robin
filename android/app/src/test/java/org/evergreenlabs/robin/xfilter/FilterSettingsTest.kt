package org.evergreenlabs.robin.xfilter

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FilterSettingsTest {

    @Test
    fun defaultIsFollowingByTime() {
        val s = FilterSettings.Default
        assertEquals(HomeFeedMode.FollowingByTime, s.homeFeedMode)
        assertTrue(s.forceFollowing)
        assertTrue(s.hideForYouTab)
        assertTrue(s.preferLatest)
        assertFalse(s.preferPopular)
    }

    @Test
    fun followingPopularModeMapsFlagsAndJson() {
        val s = FilterSettings.Default.withHomeFeedMode(HomeFeedMode.FollowingPopular)
        assertEquals(HomeFeedMode.FollowingPopular, s.homeFeedMode)
        assertTrue(s.forceFollowing)
        assertTrue(s.hideForYouTab)
        assertFalse(s.preferLatest)
        assertTrue(s.preferPopular)

        val json = s.toJsonObjectLiteral()
        assertTrue(json.contains("\"forceFollowing\":true"))
        assertTrue(json.contains("\"hideForYouTab\":true"))
        assertTrue(json.contains("\"preferLatest\":false"))
        assertTrue(json.contains("\"preferPopular\":true"))
    }

    @Test
    fun forYouModeClearsBothFollowingSortFlags() {
        val s = FilterSettings.Default.withHomeFeedMode(HomeFeedMode.ForYou)
        assertEquals(HomeFeedMode.ForYou, s.homeFeedMode)
        assertFalse(s.forceFollowing)
        assertFalse(s.hideForYouTab)
        assertFalse(s.preferLatest)
        assertFalse(s.preferPopular)

        val json = s.toJsonObjectLiteral()
        assertTrue(json.contains("\"forceFollowing\":false"))
        assertTrue(json.contains("\"preferLatest\":false"))
        assertTrue(json.contains("\"preferPopular\":false"))
    }
}
