function createAuthController({ authService, userService }) {
  return {
    register: async (req, res, next) => {
      try {
        const user = await authService.register(req.body);
        res.status(201).json({ user });
      } catch (err) {
        next(err);
      }
    },

    login: async (req, res, next) => {
      try {
        res.status(200).json(await authService.login(req.body));
      } catch (err) {
        next(err);
      }
    },

    me: async (req, res, next) => {
      try {
        res.json({ user: await userService.getProfile(req.user.id) });
      } catch (err) {
        next(err);
      }
    },
  };
}

module.exports = { createAuthController };
