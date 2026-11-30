function createUserController({ userService }) {
  return {
    getById: async (req, res, next) => {
      try {
        res.json({ user: await userService.getPublicById(req.params.id) });
      } catch (err) { next(err); }
    },

    getAvatar: async (req, res, next) => {
      try {
        await userService.streamAvatar(req.params.id, res);
      } catch (err) { next(err); }
    },

    list: async (req, res, next) => {
      try {
        res.json(await userService.list(req.query));
      } catch (err) { next(err); }
    },

    updateMe: async (req, res, next) => {
      try { res.json(await userService.updateMe({ id: req.user.id, ...req.body })); }
      catch (err) { next(err); }
    },

    deleteMe: async (req, res, next) => {
      try { res.json(await userService.deleteMe({ id: req.user.id, ...req.body })); }
      catch (err) { next(err); }
    },

    setAvatar: async (req, res, next) => {
      try { res.json({ user: await userService.setAvatar({ id: req.user.id, dataUrl: req.body.dataUrl }) }); }
      catch (err) { next(err); }
    },

    clearAvatar: async (req, res, next) => {
      try { res.json({ user: await userService.clearAvatar(req.user.id) }); }
      catch (err) { next(err); }
    },
  };
}

module.exports = { createUserController };
