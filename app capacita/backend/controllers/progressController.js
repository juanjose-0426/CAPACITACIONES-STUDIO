const pool = require('../db');
const { computeLevelsProgress } = require('../utils/unlockLogic');

// @desc    Obtener progreso del usuario actual (qué niveles están bloqueados/desbloqueados)
// @route   GET /api/progress/me
// @access  Private
const getMyProgress = async (req, res) => {
    try {
        const [userRow] = await pool.query('SELECT created_at, role FROM users WHERE id = ?', [req.user.id]);
        if (userRow.length === 0) return res.status(404).json({ message: 'Usuario no encontrado' });

        const progress = await computeLevelsProgress(
            req.user.id,
            userRow[0].role || req.user.role,
            userRow[0].created_at
        );

        res.json(progress);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error en el servidor' });
    }
};

module.exports = { getMyProgress };
