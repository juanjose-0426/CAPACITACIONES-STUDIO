const pool = require('../db');

const MS_PER_DAY = 1000 * 60 * 60 * 24;

/**
 * Calcula el estado de desbloqueo de cada nivel para un usuario.
 * - Modelos ('model'): el primer nivel se rige por unlock_days desde su registro;
 *   los siguientes se desbloquean al completar los contenidos del nivel anterior
 *   (y esperando unlock_days a partir de esa fecha si unlock_days > 0).
 * - Monitores ('monitor'): se rigen por unlock_days desde la fecha de creación de la cuenta.
 */
async function computeLevelsProgress(userId, userRole, userCreatedAt) {
    const [levels] = await pool.query(
        "SELECT * FROM levels WHERE target_role IN (?, 'both') ORDER BY order_num ASC",
        [userRole]
    );

    if (levels.length === 0) {
        return [];
    }

    const createdDate = new Date(userCreatedAt);
    const now = new Date();
    const daysSinceCreation = Math.floor((now - createdDate) / MS_PER_DAY);

    const [allContents] = await pool.query('SELECT id, level_id FROM contents ORDER BY id ASC');
    const [userViews] = await pool.query(
        'SELECT content_id, watched_at FROM content_views WHERE user_id = ?',
        [userId]
    );

    const watchedMap = new Map();
    for (const v of userViews) {
        watchedMap.set(Number(v.content_id), new Date(v.watched_at));
    }

    const contentsByLevel = new Map();
    for (const c of allContents) {
        const lid = Number(c.level_id);
        if (!contentsByLevel.has(lid)) contentsByLevel.set(lid, []);
        contentsByLevel.get(lid).push(Number(c.id));
    }

    const result = [];

    for (let i = 0; i < levels.length; i++) {
        const level = levels[i];
        const levelContentIds = contentsByLevel.get(Number(level.id)) || [];
        const completedCount = levelContentIds.filter((cid) => watchedMap.has(cid)).length;
        const totalCount = levelContentIds.length;
        const isCompleted = totalCount > 0 ? completedCount === totalCount : false;

        let latestWatchedAt = null;
        if (isCompleted && totalCount > 0) {
            for (const cid of levelContentIds) {
                const dt = watchedMap.get(cid);
                if (!latestWatchedAt || dt > latestWatchedAt) {
                    latestWatchedAt = dt;
                }
            }
        }

        let isUnlocked = false;
        let daysRemaining = 0;
        let lockReason = null;
        let lockMessage = null;
        let unlocksAt = new Date(createdDate.getTime() + level.unlock_days * MS_PER_DAY);

        if (userRole === 'model') {
            if (i === 0) {
                isUnlocked = daysSinceCreation >= level.unlock_days;
                daysRemaining = isUnlocked ? 0 : level.unlock_days - daysSinceCreation;
                if (!isUnlocked) {
                    lockReason = 'days';
                    lockMessage = `Disponible en ${daysRemaining} día(s)`;
                }
            } else {
                const prev = result[i - 1];
                const prevReady = prev.isUnlocked && (prev.totalCount === 0 || prev.isCompleted);

                if (!prevReady) {
                    isUnlocked = false;
                    lockReason = 'previous_level';
                    lockMessage = `Termina de ver el módulo anterior ("${prev.title}") para desbloquear`;
                    unlocksAt = null;
                } else if (Number(level.unlock_days || 0) <= 0) {
                    isUnlocked = true;
                    daysRemaining = 0;
                    unlocksAt = prev.latestWatchedAt || now;
                } else {
                    const baseDate = prev.latestWatchedAt || prev.unlocks_at || createdDate;
                    const daysSincePrev = Math.max(0, Math.floor((now - new Date(baseDate)) / MS_PER_DAY));
                    isUnlocked = daysSincePrev >= level.unlock_days;
                    daysRemaining = isUnlocked ? 0 : level.unlock_days - daysSincePrev;
                    unlocksAt = new Date(new Date(baseDate).getTime() + level.unlock_days * MS_PER_DAY);
                    if (!isUnlocked) {
                        lockReason = 'days';
                        lockMessage = `Disponible en ${daysRemaining} día(s)`;
                    }
                }
            }
        } else {
            isUnlocked = daysSinceCreation >= level.unlock_days;
            daysRemaining = isUnlocked ? 0 : level.unlock_days - daysSinceCreation;
            if (!isUnlocked) {
                lockReason = 'days';
                lockMessage = `Disponible en ${daysRemaining} día(s)`;
            }
        }

        result.push({
            level_id: level.id,
            title: level.title,
            description: level.description,
            order_num: level.order_num,
            target_role: level.target_role,
            unlock_days: level.unlock_days,
            isUnlocked,
            daysRemaining,
            lockReason,
            lockMessage,
            unlocks_at: unlocksAt,
            totalCount,
            completedCount,
            isCompleted,
            latestWatchedAt
        });
    }

    return result;
}

module.exports = { computeLevelsProgress };
