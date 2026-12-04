const express = require("express");
const cors = require("cors");
const axios = require("axios");
const cheerio = require("cheerio");
const rateLimit = require("express-rate-limit");

const app = express();

// Restrict CORS to Kodo frontend and local development origins
const allowedOrigins = new Set([
    "https://kodo-dev.web.app",
    "https://kodo-dev-c241e.firebaseapp.com",
    "http://localhost:3000",
    "http://localhost:5000",
    "http://localhost:5173",
    "http://127.0.0.1:5500"
]);

app.use(
    cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.has(origin)) {
                return callback(null, true);
            }
            return callback(new Error("Not allowed by CORS"));
        }
    })
);

app.use(express.json());

// Rate limit /api/stats to protect Render hours and external APIs
const statsLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        error: "Too many sync requests. Please wait a moment and try again."
    }
});

// Lightweight in-memory cache with 10-minute TTL
const CACHE_TTL_MS = 10 * 60 * 1000;
const statsCache = new Map();

function buildCacheKey(query) {
    const keys = ["github", "leetcode", "codeforces", "gfg", "codechef", "hackerrank"];
    return keys
        .map((k) => `${k}:${String(query[k] || "").trim().toLowerCase()}`)
        .join("|");
}

function getCachedStats(cacheKey) {
    const entry = statsCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        statsCache.delete(cacheKey);
        return null;
    }
    return entry.payload;
}

function setCachedStats(cacheKey, payload) {
    if (statsCache.size >= 250) {
        const oldestKey = statsCache.keys().next().value;
        if (oldestKey) statsCache.delete(oldestKey);
    }
    statsCache.set(cacheKey, {
        payload,
        expiresAt: Date.now() + CACHE_TTL_MS
    });
}

// Health check endpoint for Render and uptime monitors
app.get("/health", (req, res) => {
    res.status(200).json({
        status: "ok",
        uptimeSeconds: Math.floor(process.uptime()),
        cachedEntries: statsCache.size,
        timestamp: new Date().toISOString()
    });
});

const BROWSER_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9"
};

function build140DayArray(dateCountMap = {}) {
    const days = [];
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    for (let i = 139; i >= 0; i--) {
        const d = new Date(today);
        d.setUTCDate(today.getUTCDate() - i);
        const key = d.toISOString().slice(0, 10);
        days.push({ date: key, count: dateCountMap[key] || 0 });
    }
    return days;
}

function buildHeatmapFromUnixMap(unixSecondsMap) {
    const dateCountMap = {};
    if (unixSecondsMap && typeof unixSecondsMap === "object") {
        for (const [tsStr, cnt] of Object.entries(unixSecondsMap)) {
            const ts = Number(tsStr);
            if (!Number.isFinite(ts) || !cnt) continue;
            const key = new Date(ts * 1000).toISOString().slice(0, 10);
            dateCountMap[key] = (dateCountMap[key] || 0) + Number(cnt);
        }
    }
    return build140DayArray(dateCountMap);
}

function getGitHubHeaders() {
    const headers = {
        "User-Agent": "Kodo-Portfolio-App",
        Accept: "application/vnd.github+json"
    };
    if (process.env.GITHUB_TOKEN) {
        headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    return headers;
}

async function fetchGitHub(username) {
    if (!username) return null;
    const cleanUser = username.trim().replace(/^@/, "");
    const headers = getGitHubHeaders();

    try {
        const [userRes, reposRes, eventsRes] = await Promise.all([
            axios.get(`https://api.github.com/users/${encodeURIComponent(cleanUser)}`, {
                headers,
                timeout: 9000
            }),
            axios.get(
                `https://api.github.com/users/${encodeURIComponent(cleanUser)}/repos?per_page=100&sort=updated`,
                {
                    headers,
                    timeout: 9000
                }
            ),
            axios
                .get(`https://api.github.com/users/${encodeURIComponent(cleanUser)}/events/public?per_page=100`, {
                    headers,
                    timeout: 9000
                })
                .catch(() => ({ data: [] }))
        ]);

        const repos = reposRes.data || [];
        const totalStars = repos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0);

        const langCounts = {};
        repos.forEach((r) => {
            if (r.language) langCounts[r.language] = (langCounts[r.language] || 0) + 1;
        });
        const topLanguages = Object.entries(langCounts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(([lang, count]) => ({ lang, count }));

        const ghDateMap = {};
        (eventsRes.data || []).forEach((ev) => {
            if (ev?.created_at) {
                const dayKey = String(ev.created_at).slice(0, 10);
                ghDateMap[dayKey] = (ghDateMap[dayKey] || 0) + 1;
            }
        });

        return {
            username: cleanUser,
            profileUrl: `https://github.com/${cleanUser}`,
            publicRepos: userRes.data.public_repos || 0,
            followers: userRes.data.followers || 0,
            following: userRes.data.following || 0,
            totalStars,
            topLanguages,
            heatmap: build140DayArray(ghDateMap),
            recentRepos: repos.slice(0, 6).map((r) => ({
                name: r.name,
                description: r.description || "No description provided.",
                language: r.language || "Code",
                stars: r.stargazers_count || 0,
                forks: r.forks_count || 0,
                url: r.html_url
            }))
        };
    } catch (err) {
        const status = err.response?.status;
        console.error(`GitHub fetch failed for "${cleanUser}":`, status || err.message);
        return {
            username: cleanUser,
            profileUrl: `https://github.com/${cleanUser}`,
            heatmap: build140DayArray({}),
            error: status === 403 ? "GitHub API rate limit reached" : "Could not fetch GitHub profile"
        };
    }
}

async function fetchLeetCode(username) {
    if (!username) return null;
    const cleanUser = username.trim().replace(/^@/, "");
    try {
        const query = `
      query getUserProfile($username: String!) {
        matchedUser(username: $username) {
          username
          submitStats: submitStatsGlobal {
            acSubmissionNum {
              difficulty
              count
            }
          }
          userCalendar {
            streak
            totalActiveDays
            submissionCalendar
          }
        }
        userContestRanking(username: $username) {
          rating
          globalRanking
          attendedContestsCount
        }
      }
    `;

        const res = await axios.post(
            "https://leetcode.com/graphql",
            { query, variables: { username: cleanUser } },
            {
                headers: {
                    "Content-Type": "application/json",
                    Referer: "https://leetcode.com",
                    ...BROWSER_HEADERS
                },
                timeout: 9000
            }
        );

        const user = res.data?.data?.matchedUser;
        if (!user) {
            return {
                username: cleanUser,
                profileUrl: `https://leetcode.com/u/${cleanUser}`,
                heatmap: build140DayArray({}),
                error: "LeetCode user not found"
            };
        }

        const stats = user.submitStats?.acSubmissionNum || [];
        const getCount = (diff) => stats.find((s) => s.difficulty === diff)?.count || 0;

        let calendarObj = {};
        try {
            calendarObj = JSON.parse(user.userCalendar?.submissionCalendar || "{}");
        } catch (_) {
            calendarObj = {};
        }

        return {
            username: cleanUser,
            profileUrl: `https://leetcode.com/u/${cleanUser}`,
            totalSolved: getCount("All"),
            easy: getCount("Easy"),
            medium: getCount("Medium"),
            hard: getCount("Hard"),
            streak: user.userCalendar?.streak || 0,
            totalActiveDays: user.userCalendar?.totalActiveDays || 0,
            rating: Math.round(res.data?.data?.userContestRanking?.rating || 0),
            contestsAttended: res.data?.data?.userContestRanking?.attendedContestsCount || 0,
            heatmap: buildHeatmapFromUnixMap(calendarObj)
        };
    } catch (err) {
        return {
            username: cleanUser,
            profileUrl: `https://leetcode.com/u/${cleanUser}`,
            heatmap: build140DayArray({}),
            error: "Could not fetch LeetCode stats"
        };
    }
}

async function fetchCodeforces(handle) {
    if (!handle) return null;
    const cleanHandle = handle.trim().replace(/^@/, "");
    try {
        const [infoRes, statusRes] = await Promise.all([
            axios.get(`https://codeforces.com/api/user.info?handles=${encodeURIComponent(cleanHandle)}`, { timeout: 9000 }),
            axios.get(`https://codeforces.com/api/user.status?handle=${encodeURIComponent(cleanHandle)}`, { timeout: 9000 })
        ]);

        const info = infoRes.data?.result?.[0];
        const submissions = statusRes.data?.result || [];
        const solvedSet = new Set();
        const cfUnixMap = {};

        submissions.forEach((sub) => {
            if (sub.creationTimeSeconds) {
                cfUnixMap[sub.creationTimeSeconds] = (cfUnixMap[sub.creationTimeSeconds] || 0) + 1;
            }
            if (sub.verdict === "OK" && sub.problem) {
                solvedSet.add(`${sub.problem.contestId || ""}-${sub.problem.index}`);
            }
        });

        return {
            username: cleanHandle,
            profileUrl: `https://codeforces.com/profile/${cleanHandle}`,
            rating: info?.rating || 0,
            maxRating: info?.maxRating || 0,
            rank: info?.rank || "Unrated",
            maxRank: info?.maxRank || "Unrated",
            totalSolved: solvedSet.size,
            heatmap: buildHeatmapFromUnixMap(cfUnixMap)
        };
    } catch (err) {
        return {
            username: cleanHandle,
            profileUrl: `https://codeforces.com/profile/${cleanHandle}`,
            heatmap: build140DayArray({}),
            error: "Codeforces handle not found"
        };
    }
}

async function fetchCodeChef(handle) {
    if (!handle) return null;
    const cleanHandle = handle.trim().replace(/^@/, "");
    try {
        const res = await axios.get(`https://www.codechef.com/users/${encodeURIComponent(cleanHandle)}`, {
            headers: BROWSER_HEADERS,
            timeout: 10000
        });

        const html = String(res.data || "");
        const $ = cheerio.load(html);
        const bodyText = $("body").text().replace(/\s+/g, " ");

        let rating = 0;
        const ratingEl = $(".rating-number, [class*='rating-number']").first().text().trim();
        const ratingMatch = ratingEl.match(/(\d{3,4})/) || bodyText.match(/Current\s*Rating\s*(\d{3,4})/i);
        if (ratingMatch) rating = parseInt(ratingMatch[1], 10);

        let highestRating = rating;
        const highestMatch =
            bodyText.match(/Highest\s*Rating\s*(\d{3,4})/i) ||
            html.match(/"highestRating"\s*:\s*"?(\d{3,4})"?/i);
        if (highestMatch) highestRating = parseInt(highestMatch[1], 10);

        let stars = "Unrated";
        const starText = $(".rating-star, [class*='rating-star']").first().text().trim();
        const starMatch = starText.match(/(\d)\s*★/) || bodyText.match(/(\d)\s*★/);
        if (starMatch) {
            stars = `${starMatch[1]}★`;
        } else if (rating > 0) {
            stars = rating >= 2000 ? "5★" : rating >= 1800 ? "4★" : rating >= 1600 ? "3★" : rating >= 1400 ? "2★" : "1★";
        }

        let totalSolved = 0;
        const solvedMatch =
            bodyText.match(/Total\s*Problems\s*Solved\s*:?\s*(\d+)/i) ||
            bodyText.match(/Problems\s*Solved\s*:?\s*(\d+)/i);
        if (solvedMatch) totalSolved = parseInt(solvedMatch[1], 10);

        const contestHistory = [];
        const allContestsMatch = html.match(/var\s+all_rating\s*=\s*(\[[\s\S]*?\]);/);
        if (allContestsMatch && allContestsMatch[1]) {
            try {
                const parsed = JSON.parse(allContestsMatch[1]);
                if (Array.isArray(parsed)) {
                    parsed.slice(-12).forEach((item) => {
                        contestHistory.push({
                            contest: item.name || item.code || "Rated Contest",
                            date: item.end_date || "",
                            rating: Number(item.rating) || 0,
                            rank: item.rank || "—"
                        });
                    });
                }
            } catch (_) {
                // Ignore JSON parse fallback errors
            }
        }

        if (!rating && contestHistory.length > 0) {
            rating = contestHistory[contestHistory.length - 1].rating || 0;
        }

        return {
            username: cleanHandle,
            profileUrl: `https://www.codechef.com/users/${cleanHandle}`,
            rating,
            highestRating: Math.max(highestRating, rating),
            stars,
            contestsAttended: contestHistory.length,
            totalSolved,
            contestHistory
        };
    } catch (err) {
        return {
            username: cleanHandle,
            profileUrl: `https://www.codechef.com/users/${cleanHandle}`,
            rating: 0,
            highestRating: 0,
            stars: "Unrated",
            contestsAttended: 0,
            totalSolved: 0,
            contestHistory: [],
            error: "Could not load public CodeChef profile data"
        };
    }
}

async function fetchGFG(username) {
    if (!username) return null;
    const cleanUser = username
        .trim()
        .replace(/^https?:\/\/(www\.)?geeksforgeeks\.org\/profile\//i, "")
        .replace(/^https?:\/\/(www\.)?geeksforgeeks\.org\/user\//i, "")
        .replace(/\/+$/, "");

    try {
        const res = await axios.get(
            `https://www.geeksforgeeks.org/profile/${encodeURIComponent(cleanUser)}`,
            {
                headers: BROWSER_HEADERS,
                timeout: 10000
            }
        );
        const $ = cheerio.load(String(res.data || ""));
        const bodyText = $("body").text().replace(/\s+/g, " ");

        const scoreMatch =
            bodyText.match(/Coding\s*Score\s*(\d[\d,]*)/i) ||
            bodyText.match(/Score\s*:?\s*(\d[\d,]*)/i);
        const solvedMatch =
            bodyText.match(/Problems\s*Solved\s*(\d[\d,]*)/i) ||
            bodyText.match(/Total\s*Problems\s*Solved\s*:?\s*(\d[\d,]*)/i);
        const streakMatch =
            bodyText.match(/POTD\s*Streak\s*:?\s*(\d+)/i) ||
            bodyText.match(/Streak\s*:?\s*(\d+)/i);

        return {
            username: cleanUser,
            profileUrl: `https://www.geeksforgeeks.org/profile/${cleanUser}`,
            totalSolved: solvedMatch ? parseInt(solvedMatch[1].replace(/,/g, ""), 10) : 0,
            codingScore: scoreMatch ? parseInt(scoreMatch[1].replace(/,/g, ""), 10) : 0,
            streak: streakMatch ? parseInt(streakMatch[1], 10) : 0
        };
    } catch (err) {
        return {
            username: cleanUser,
            profileUrl: `https://www.geeksforgeeks.org/profile/${cleanUser}`,
            totalSolved: 0,
            codingScore: 0,
            streak: 0,
            error: "GFG dynamic profile not exposed in static HTML"
        };
    }
}

async function fetchHackerRank(username) {
    if (!username) return null;
    const cleanUser = username
        .trim()
        .replace(/^https?:\/\/(www\.)?hackerrank\.com\/profile\//i, "")
        .replace(/^@/, "")
        .replace(/\/+$/, "");

    const profileUrl = `https://www.hackerrank.com/profile/${encodeURIComponent(cleanUser)}`;

    try {
        const [badgesRes, recentRes] = await Promise.all([
            axios.get(`https://www.hackerrank.com/rest/hackers/${encodeURIComponent(cleanUser)}/badges`, {
                headers: { ...BROWSER_HEADERS, Accept: "application/json" },
                timeout: 9000
            }),
            axios
                .get(`https://www.hackerrank.com/rest/hackers/${encodeURIComponent(cleanUser)}/recent_challenges?limit=50`, {
                    headers: { ...BROWSER_HEADERS, Accept: "application/json" },
                    timeout: 9000
                })
                .catch(() => ({ data: { models: [] } }))
        ]);

        const rawBadges = badgesRes.data?.models || [];
        const badges = rawBadges.map((b) => ({
            name: b.badge_name || "Skill Badge",
            stars: Number(b.stars) || 0,
            solved: Number(b.solved) || 0,
            totalChallenges: Number(b.total_challenges) || 0
        }));

        const totalStars = badges.reduce((sum, b) => sum + b.stars, 0);
        const solvedFromBadges = badges.reduce((sum, b) => sum + b.solved, 0);
        const recentCount = Array.isArray(recentRes.data?.models) ? recentRes.data.models.length : 0;

        return {
            username: cleanUser,
            profileUrl,
            badgesCount: badges.length,
            totalStars,
            solvedCount: Math.max(solvedFromBadges, recentCount),
            badges
        };
    } catch (err) {
        return {
            username: cleanUser,
            profileUrl,
            badgesCount: 0,
            totalStars: 0,
            solvedCount: 0,
            badges: [],
            error: "HackerRank public badge JSON is restricted or blocked for this request"
        };
    }
}

app.get("/api/stats", statsLimiter, async (req, res) => {
    const { github, leetcode, codeforces, gfg, codechef, hackerrank, refresh } = req.query;
    const cacheKey = buildCacheKey(req.query);
    const forceRefresh = refresh === "1" || refresh === "true";

    if (!forceRefresh) {
        const cached = getCachedStats(cacheKey);
        if (cached) {
            res.set("X-Kodo-Cache", "HIT");
            return res.json(cached);
        }
    }

    const [ghData, lcData, cfData, ccData, gfgData, hrData] = await Promise.all([
        fetchGitHub(github),
        fetchLeetCode(leetcode),
        fetchCodeforces(codeforces),
        fetchCodeChef(codechef),
        fetchGFG(gfg),
        fetchHackerRank(hackerrank)
    ]);

    const totalSolved =
        (lcData?.totalSolved || 0) +
        (cfData?.totalSolved || 0) +
        (ccData?.totalSolved || 0) +
        (gfgData?.totalSolved || 0) +
        (hrData?.solvedCount || 0);

    const activeStreak = Math.max(lcData?.streak || 0, gfgData?.streak || 0);

    const mergedMap = {};
    [...(lcData?.heatmap || []), ...(cfData?.heatmap || []), ...(ghData?.heatmap || [])].forEach(
        ({ date, count }) => {
            mergedMap[date] = (mergedMap[date] || 0) + (count || 0);
        }
    );
    const unifiedHeatmap = build140DayArray(mergedMap);

    const responsePayload = {
        lastUpdated: new Date().toISOString(),
        summary: {
            totalSolved,
            activeStreak,
            githubRepos: ghData?.publicRepos || 0,
            githubStars: ghData?.totalStars || 0,
            hackerrankStars: hrData?.totalStars || 0,
            hackerrankBadges: hrData?.badgesCount || 0
        },
        unifiedHeatmap,
        platforms: {
            github: ghData,
            leetcode: lcData,
            codeforces: cfData,
            codechef: ccData,
            gfg: gfgData,
            hackerrank: hrData
        }
    };

    setCachedStats(cacheKey, responsePayload);
    res.set("X-Kodo-Cache", "MISS");
    return res.json(responsePayload);
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Kodo Stats Engine running on http://localhost:${PORT}`));